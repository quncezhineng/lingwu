/**
 * 邀请奖励：为每个用户生成唯一邀请码，好友经邀请链接注册后，邀请人获得积分。
 *
 * 设计要点（详见 `docs/PRD-灵悟-会员与积分体系.md`）：
 * - 全部落现有 `Store`（system 命名空间），新增 kind、不建表迁移：
 *   `invite-codes`（码 → 邀请人）/ `invite-owners`（邀请人 → 码）/ `invite-claims`（归因去重）。
 * - 邀请码与邀请人一一对应：同一用户永远拿到同一个码（`invite-owners` 做反向索引）。
 * - 归因幂等靠 `insertIfAbsent`：以「被邀请人 owner」为 claim 的 id，天然去重，
 *   同一新用户重复回调只发一次奖励；自己邀请自己直接跳过。
 * - 发奖复用 `CreditsService.grant`（`type: "invite"` 记账），进免费分桶。
 */
import { randomBytes } from "node:crypto";
import type { Hono } from "hono";
import type { CreditsService } from "./credits.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { backgroundFailure } from "./log.ts";

/** 与身份层一致的 system 命名空间：邀请数据跨账号，不挂在某个用户下。 */
const SYSTEM_OWNER = "system";

/** Store 里使用的 kind。 */
export const INVITE_CODE_KIND = "invite-codes";
export const INVITE_OWNER_KIND = "invite-owners";
export const INVITE_CLAIM_KIND = "invite-claims";

/** 每成功邀请一位新用户，邀请人获得的积分。 */
export const INVITE_REWARD_CREDITS = 500;

/**
 * 邀请码字母表：去掉易混的 0/O/1/I，共 32 个字符；8 位约 40 bit 熵，
 * 短、好读、难猜，足够防遍历。
 */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const MAX_GENERATE_ATTEMPTS = 6;

/** 码 → 邀请人（正向索引，用于按码反查）。 */
export interface InviteCode {
  /** 邀请码本身。 */
  id: string;
  inviterId: string;
  createdAt: number;
}

/** 邀请人 → 码（反向索引，用于幂等生成）。 */
export interface InviteOwnerCode {
  /** 邀请人 owner。 */
  id: string;
  code: string;
  createdAt: number;
}

/** 一次邀请归因记录（id = 被邀请人 owner，天然去重）。 */
export interface InviteClaim {
  id: string;
  inviterId: string;
  code: string;
  reward: number;
  createdAt: number;
}

/** 邀请统计：已邀请人数 + 累计获得积分。 */
export interface InviteStats {
  invited: number;
  credits: number;
}

/** 邀请弹窗所需的全部数据。 */
export interface InviteView extends InviteStats {
  code: string;
  link: string;
  /** 每成功邀请一位新用户可得的积分（供前端展示，避免前后端各写一份）。 */
  reward: number;
}

/** 归因结果：成功发奖、或未发奖的具体原因。 */
export type ClaimOutcome =
  | { granted: true; inviterId: string; reward: number }
  | { granted: false; reason: "invalid" | "self" | "duplicate" };

/** 生成一个随机邀请码。 */
function newInviteCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index++) {
    code += CODE_ALPHABET[bytes[index] % CODE_ALPHABET.length];
  }
  return code;
}

export class InviteService {
  constructor(
    private readonly db: Store,
    private readonly credits: CreditsService,
    private readonly options: { baseUrl: string },
  ) {}

  /** 读取（必要时生成）某用户的邀请码；同一用户永远拿到同一个码。 */
  async ensureCode(owner: string): Promise<string> {
    const existing = await this.db.get<InviteOwnerCode>(SYSTEM_OWNER, INVITE_OWNER_KIND, owner);
    if (existing) return existing.code;
    for (let attempt = 0; attempt < MAX_GENERATE_ATTEMPTS; attempt++) {
      const code = newInviteCode();
      // 先占码：同一码全局唯一，占不到说明撞车，换一个再试。
      const codeCreated = await this.db.insertIfAbsent<InviteCode>(SYSTEM_OWNER, INVITE_CODE_KIND, {
        id: code,
        inviterId: owner,
        createdAt: Date.now(),
      });
      if (!codeCreated) continue;
      // 再占「邀请人 → 码」反向索引，占不到说明并发下别人先建了，回读他家码。
      const ownerCreated = await this.db.insertIfAbsent<InviteOwnerCode>(
        SYSTEM_OWNER,
        INVITE_OWNER_KIND,
        { id: owner, code, createdAt: Date.now() },
      );
      if (ownerCreated) return code;
      await this.db
        .remove(SYSTEM_OWNER, INVITE_CODE_KIND, code)
        .catch((error) => backgroundFailure("invite.code", error));
      const raced = await this.db.get<InviteOwnerCode>(SYSTEM_OWNER, INVITE_OWNER_KIND, owner);
      if (raced) return raced.code;
    }
    throw new AppError("Could not generate an invite code. Try again.", 500);
  }

  /** 按邀请码反查邀请人；无效码返回 null。大小写不敏感。 */
  async resolveInviter(code: string): Promise<string | null> {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return null;
    const record = await this.db.get<InviteCode>(SYSTEM_OWNER, INVITE_CODE_KIND, normalized);
    return record?.inviterId ?? null;
  }

  /** 邀请统计：已邀请人数 + 累计获得积分。 */
  async stats(owner: string): Promise<InviteStats> {
    const claims = await this.db.listByField<InviteClaim>(
      SYSTEM_OWNER,
      INVITE_CLAIM_KIND,
      "inviterId",
      owner,
    );
    return {
      invited: claims.length,
      credits: claims.reduce((sum, claim) => sum + (claim.reward ?? 0), 0),
    };
  }

  /** 邀请弹窗所需的全部数据：邀请码、邀请链接、统计。 */
  async view(owner: string): Promise<InviteView> {
    const [code, stats] = await Promise.all([this.ensureCode(owner), this.stats(owner)]);
    return { code, link: this.linkFor(code), reward: INVITE_REWARD_CREDITS, ...stats };
  }

  /** 由邀请码拼出面向好友的注册链接（指向前端首页，带上邀请码）。 */
  linkFor(code: string): string {
    const base = this.options.baseUrl.replace(/\/+$/, "");
    return `${base}/?invite=${encodeURIComponent(code)}`;
  }

  /**
   * 归因一次邀请并给邀请人发奖。
   *
   * - 无效码 / 自己邀自己 → 不发奖；
   * - 同一被邀请人重复归因 → `insertIfAbsent` 去重，只发一次；
   * - 发奖失败只记后台日志，不阻断注册主流程。
   */
  async claimInvite(inviteeOwner: string, code: string): Promise<ClaimOutcome> {
    const inviterId = await this.resolveInviter(code);
    if (!inviterId) return { granted: false, reason: "invalid" };
    if (inviterId === inviteeOwner) return { granted: false, reason: "self" };
    const claim = await this.db.insertIfAbsent<InviteClaim>(SYSTEM_OWNER, INVITE_CLAIM_KIND, {
      id: inviteeOwner,
      inviterId,
      code: code.trim().toUpperCase(),
      reward: INVITE_REWARD_CREDITS,
      createdAt: Date.now(),
    });
    if (!claim) return { granted: false, reason: "duplicate" };
    await this.credits
      .grant(inviterId, {
        type: "invite",
        bucket: "free",
        amount: INVITE_REWARD_CREDITS,
        description: "Invite reward",
      })
      .catch((error) => backgroundFailure("invite.grant", error));
    return { granted: true, inviterId, reward: INVITE_REWARD_CREDITS };
  }
}

/** 邀请相关路由（挂在 `/api/*` 鉴权中间件之后）。 */
export function inviteRoutes(
  app: Hono<{ Variables: { owner: string } }>,
  deps: { invites: InviteService },
) {
  // 当前用户的邀请码 / 邀请链接 / 邀请统计；首次访问时惰性生成邀请码。
  app.get("/api/invite", async (c) => {
    return c.json(await deps.invites.view(c.get("owner")));
  });
}

/**
 * 邀请奖励的回归测试。
 *
 * 覆盖方案里要求验证的关键点：
 * - 邀请码对同一用户幂等（永远同一个码），跨用户不重复；
 * - 按码反查邀请人（大小写不敏感）；
 * - 好友首次注册归因后，邀请人获得 500 积分，并记一条 `invite` 流水；
 * - 自己邀请自己、无效码、同一新用户重复回调都不重复发奖。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { CreditsService, SIGNUP_BONUS_CREDITS } from "../apps/server/src/credits.ts";
import { createStore } from "../apps/server/src/db.ts";
import { INVITE_REWARD_CREDITS, InviteService } from "../apps/server/src/invite.ts";

const BASE_URL = "https://lingwu.example";

function makeInvites(db: Awaited<ReturnType<typeof createStore>>): {
  invites: InviteService;
  credits: CreditsService;
} {
  const credits = new CreditsService(db);
  return { invites: new InviteService(db, credits, { baseUrl: BASE_URL }), credits };
}

test("邀请码对同一用户幂等，跨用户不重复", async () => {
  const db = await createStore();
  try {
    const { invites } = makeInvites(db);
    const first = await invites.ensureCode("alice");
    const again = await invites.ensureCode("alice");
    assert.equal(first, again, "同一用户多次获取应拿到同一个码");
    assert.match(first, /^[A-HJ-NP-Z2-9]{8}$/, "码应为 8 位、去掉易混字符");

    const bob = await invites.ensureCode("bob");
    assert.notEqual(first, bob, "不同用户应拿到不同的码");
  } finally {
    await db.close();
  }
});

test("按码可反查邀请人，且大小写不敏感", async () => {
  const db = await createStore();
  try {
    const { invites } = makeInvites(db);
    const code = await invites.ensureCode("alice");
    assert.equal(await invites.resolveInviter(code), "alice");
    assert.equal(await invites.resolveInviter(code.toLowerCase()), "alice", "小写也应能反查");
    assert.equal(await invites.resolveInviter(`  ${code}  `), "alice", "前后空格应被忽略");
    assert.equal(await invites.resolveInviter("NOSUCHCD"), null, "无效码返回 null");
  } finally {
    await db.close();
  }
});

test("view 返回邀请码、邀请链接、奖励额与初始统计", async () => {
  const db = await createStore();
  try {
    const { invites } = makeInvites(db);
    const view = await invites.view("alice");
    assert.equal(view.reward, INVITE_REWARD_CREDITS);
    assert.equal(view.invited, 0);
    assert.equal(view.credits, 0);
    assert.equal(view.link, `${BASE_URL}/?invite=${view.code}`);
  } finally {
    await db.close();
  }
});

test("邀请链接基址的尾部斜杠会被去掉", async () => {
  const db = await createStore();
  try {
    const credits = new CreditsService(db);
    const invites = new InviteService(db, credits, { baseUrl: `${BASE_URL}/` });
    const view = await invites.view("alice");
    assert.equal(view.link, `${BASE_URL}/?invite=${view.code}`);
  } finally {
    await db.close();
  }
});

test("好友首次注册归因后，邀请人获得 500 积分并记录 invite 流水", async () => {
  const db = await createStore();
  try {
    const { invites, credits } = makeInvites(db);
    const code = await invites.ensureCode("alice");

    const outcome = await invites.claimInvite("bob", code);
    assert.deepEqual(outcome, {
      granted: true,
      inviterId: "alice",
      reward: INVITE_REWARD_CREDITS,
    });

    const account = await credits.summary("alice");
    assert.equal(
      account.balance,
      SIGNUP_BONUS_CREDITS + INVITE_REWARD_CREDITS,
      "邀请人余额应为注册赠送 + 邀请奖励",
    );

    const ledger = await credits.listLedger("alice");
    const invited = ledger.filter((entry) => entry.type === "invite");
    assert.equal(invited.length, 1, "应恰好记一条 invite 流水");
    assert.equal(invited[0].amount, INVITE_REWARD_CREDITS);

    const stats = await invites.stats("alice");
    assert.deepEqual(stats, { invited: 1, credits: INVITE_REWARD_CREDITS });
  } finally {
    await db.close();
  }
});

test("同一被邀请人重复回调不重复发奖", async () => {
  const db = await createStore();
  try {
    const { invites, credits } = makeInvites(db);
    const code = await invites.ensureCode("alice");

    const first = await invites.claimInvite("bob", code);
    assert.equal(first.granted, true);

    const second = await invites.claimInvite("bob", code);
    assert.deepEqual(second, { granted: false, reason: "duplicate" });

    const account = await credits.summary("alice");
    assert.equal(
      account.balance,
      SIGNUP_BONUS_CREDITS + INVITE_REWARD_CREDITS,
      "重复回调不应再加分",
    );
    assert.equal((await invites.stats("alice")).invited, 1);
  } finally {
    await db.close();
  }
});

test("自己邀请自己不发奖", async () => {
  const db = await createStore();
  try {
    const { invites } = makeInvites(db);
    const code = await invites.ensureCode("alice");
    const outcome = await invites.claimInvite("alice", code);
    assert.deepEqual(outcome, { granted: false, reason: "self" });
    assert.equal((await invites.stats("alice")).invited, 0);
  } finally {
    await db.close();
  }
});

test("无效邀请码不发奖", async () => {
  const db = await createStore();
  try {
    const { invites } = makeInvites(db);
    const outcome = await invites.claimInvite("bob", "NOTACODE");
    assert.deepEqual(outcome, { granted: false, reason: "invalid" });
  } finally {
    await db.close();
  }
});

test("小写邀请码同样可完成归因", async () => {
  const db = await createStore();
  try {
    const { invites, credits } = makeInvites(db);
    const code = await invites.ensureCode("alice");
    const outcome = await invites.claimInvite("bob", code.toLowerCase());
    assert.equal(outcome.granted, true);
    assert.equal(
      (await credits.summary("alice")).balance,
      SIGNUP_BONUS_CREDITS + INVITE_REWARD_CREDITS,
    );
  } finally {
    await db.close();
  }
});

test("不同好友分别归因，邀请统计累加", async () => {
  const db = await createStore();
  try {
    const { invites } = makeInvites(db);
    const code = await invites.ensureCode("alice");
    await invites.claimInvite("bob", code);
    await invites.claimInvite("carol", code);
    assert.deepEqual(await invites.stats("alice"), {
      invited: 2,
      credits: INVITE_REWARD_CREDITS * 2,
    });
  } finally {
    await db.close();
  }
});

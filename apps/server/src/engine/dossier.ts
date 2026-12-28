/**
 * 标的底座服务（WK-01）：把九类字段收口成一条 `SymbolDossier`，并按「Agent 填候选、
 * 人确认」的原则自动填充**候选值**。
 *
 * 填充策略（见 PRD §6 WK-01 / §7 D6）：
 * - 只填**空**字段，绝不覆盖用户已确认的值；`refresh` 可再次补齐仍为空的字段。
 * - 候选来自既有本地能力，不发明数据：档案取自观察列表标的元数据，财务底稿取自财报解析
 *   （回退研报），估值取自最新研报，公告取自公告聚合服务，观点引用 `InvestmentNote.id`。
 * - 每个非空字段带 `sources`（展示名 + 链接 + 抓取时间），无来源的字段由前端标「待确认」。
 *
 * 状态机（单向流转）属 WK-02，本服务只维护 `stage` 的初值（建档即 `filed`）。
 */
import { randomUUID } from "node:crypto";
import type {
  DossierFields,
  DossierSource,
  SymbolDossier,
} from "../../../../packages/domain/src/dossier.ts";
import {
  type Market,
  normalizeYahooSymbol,
  resolveMarket,
} from "../../../../packages/integrations/src/market-data.ts";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import type { AnnouncementsService } from "./announcements.ts";
import type { EventCalendarService } from "./event-calendar.ts";
import type { FinancialParseResult, FinancialsService } from "./financials.ts";
import type { NotesService } from "./notes.ts";
import { findLatestResearchReport } from "./research.ts";
import type { SymbolMeta } from "./watchlists.ts";

const DOSSIER_KIND = "dossiers";
const SYMBOL_KIND = "symbols";
/** 自动填充时最多带上的公告条数（底座只需「可点开来源」的近期几条）。 */
const ANNOUNCEMENT_CANDIDATES = 10;
/** 自动填充时最多引用的观点条数。 */
const VIEW_CANDIDATES = 100;

/** 档案候选：名称 / 行业 / 市场 + 来源（观察列表）。 */
interface ProfileCandidate {
  name?: string;
  sector?: string;
  market: Market;
  sources: DossierSource[];
}

/** 一条带来源标注的候选值（对象型字段统一形状）。 */
type Sourced<T> = T & { sources: DossierSource[] };

export interface DossierDeps {
  announcements?: AnnouncementsService;
  /** 事件日历（WK-04）：把临近财报日 / 解禁 / 分红写进 `fields.events`。 */
  events?: EventCalendarService;
  financials?: FinancialsService;
  notes?: NotesService;
}

export class DossiersService {
  constructor(
    private readonly db: Store,
    private readonly deps: DossierDeps = {},
  ) {}

  async list(owner: string): Promise<SymbolDossier[]> {
    return this.db.list<SymbolDossier>(owner, DOSSIER_KIND);
  }

  /** 按 `symbolCode` 反查底座（记录 id 是 uuid，逻辑键是标的代码）。 */
  private async find(owner: string, code: string): Promise<SymbolDossier | null> {
    const rows = await this.db.listByField<SymbolDossier>(owner, DOSSIER_KIND, "symbolCode", code);
    return rows[0] ?? null;
  }

  /** 打开任一底座：不存在则建档并填一批候选；已存在则原样返回（打开要快）。 */
  async get(owner: string, symbolCode: string): Promise<SymbolDossier> {
    const code = normalizeYahooSymbol(symbolCode);
    const found = await this.find(owner, code);
    if (found) return found;
    return this.db.put(owner, DOSSIER_KIND, await this.build(owner, code));
  }

  /** 手动补齐仍是空的字段（会联网取公告）。已确认的字段不受影响。 */
  async refresh(owner: string, symbolCode: string): Promise<SymbolDossier> {
    const code = normalizeYahooSymbol(symbolCode);
    const found = await this.find(owner, code);
    if (!found) return this.get(owner, code);
    const next: SymbolDossier = {
      ...found,
      fields: await this.collect(owner, code, found.market, found.fields),
      updatedAt: new Date().toISOString(),
    };
    return this.db.put(owner, DOSSIER_KIND, next);
  }

  /** 写入 / 修正字段（人确认或 Agent 补写）。只合并传入的字段组。 */
  async updateFields(
    owner: string,
    symbolCode: string,
    patch: DossierFields,
  ): Promise<SymbolDossier> {
    const dossier = await this.get(owner, symbolCode);
    const next: SymbolDossier = {
      ...dossier,
      fields: { ...dossier.fields, ...patch },
      updatedAt: new Date().toISOString(),
    };
    return this.db.put(owner, DOSSIER_KIND, next);
  }

  async remove(owner: string, symbolCode: string): Promise<void> {
    const dossier = await this.find(owner, normalizeYahooSymbol(symbolCode));
    if (!dossier) throw new AppError("Dossier not found", 404);
    await this.db.remove(owner, DOSSIER_KIND, dossier.id);
  }

  private async build(owner: string, code: string): Promise<SymbolDossier> {
    const market = resolveMarket(code);
    const at = new Date().toISOString();
    return {
      id: randomUUID(),
      ownerId: owner,
      symbolCode: code,
      market,
      // 建档即「已建档（filed）」；后续单向流转由 WK-02 的状态机负责。
      stage: { pool: "filed", review: "no_event", settle: "unarchived" },
      fields: await this.collect(owner, code, market, {}),
      updatedAt: at,
    };
  }

  /** 收集候选：只补 `existing` 里为空的字段组。 */
  private async collect(
    owner: string,
    code: string,
    market: Market,
    existing: DossierFields,
  ): Promise<DossierFields> {
    const fields: DossierFields = { ...existing };

    if (!fields.profile) {
      const meta = await this.db.get<SymbolMeta>(owner, SYMBOL_KIND, code);
      if (meta) {
        const profile: ProfileCandidate = {
          ...(meta.name ? { name: meta.name } : {}),
          ...(meta.sector ? { sector: meta.sector } : {}),
          market: meta.market ?? market,
          sources: [{ label: "观察列表", fetchedAt: meta.updated_at }],
        };
        fields.profile = profile;
      }
    }

    if (!fields.financials?.length) {
      const financials = await this.financialCandidates(owner, code);
      if (financials.length > 0) fields.financials = financials;
    }

    if (!fields.valuation) {
      const report = await findLatestResearchReport(this.db, owner, code).catch(() => null);
      const valuation = report?.sections.valuation;
      if (valuation && Object.keys(valuation).length > 0) {
        const sourced: Sourced<Record<string, unknown>> = {
          ...valuation,
          sources: [{ label: "研报", fetchedAt: report.generated_at }],
        };
        fields.valuation = sourced;
      }
    }

    if (!fields.announcements?.length && this.deps.announcements) {
      const listed = await this.deps.announcements
        .list(code, ANNOUNCEMENT_CANDIDATES, { owner })
        .catch(() => null);
      if (listed && listed.filings.length > 0) fields.announcements = listed.filings;
    }

    if (!fields.events?.length && this.deps.events) {
      const listed = await this.deps.events.list(code).catch(() => null);
      if (listed && listed.items.length > 0) fields.events = listed.items;
    }

    if (!fields.views?.length && this.deps.notes) {
      const notes = await this.deps.notes
        .list(owner, { symbol: code, limit: VIEW_CANDIDATES })
        .catch(() => []);
      if (notes.length > 0) fields.views = notes.map((note) => note.id);
    }

    return fields;
  }

  /** 财务底稿候选：优先用财报解析结果，回退研报财务段；都没有则空。 */
  private async financialCandidates(
    owner: string,
    code: string,
  ): Promise<Sourced<FinancialParseResult>[]> {
    if (this.deps.financials) {
      const parsed = await this.deps.financials.latest(owner, code).catch(() => null);
      if (parsed) {
        const at = parsed.parsed_at;
        return [
          {
            ...parsed,
            sources: [
              {
                label: "财报解析",
                ...(parsed.source_url ? { url: parsed.source_url } : {}),
                fetchedAt: at,
              },
            ],
          },
        ];
      }
    }
    const report = await findLatestResearchReport(this.db, owner, code).catch(() => null);
    const financials = report?.sections.financials;
    if (financials && Object.keys(financials).length > 0) {
      return [
        {
          ...(financials as unknown as FinancialParseResult),
          sources: [{ label: "研报", fetchedAt: report.generated_at }],
        },
      ];
    }
    return [];
  }
}

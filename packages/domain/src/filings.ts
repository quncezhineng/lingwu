/**
 * 公告 / 披露记录（标的底座 `announcements` 字段的原始形态）。
 *
 * 跨市场统一形状：A 股走内置权威金融库，美股走 SEC EDGAR，港股走用户已连接的公告类连接器；
 * 来源差异全部在服务端收敛，前端只认这一种结构。
 * 方案见 docs/技术方案-公告数据接入.md。
 */

/** 一条公告 / 披露记录。 */
export interface Filing {
  /** 稳定去重键：来源内唯一（原文 URL 或来源自带的公告号）。 */
  id: string;
  /** 应用规范代码，与 watchlist / 详情页口径一致。 */
  symbol: string;
  market: "CN" | "HK" | "US";
  title: string;
  /** 类型标签：定期报告 / 8-K / 权益变动 …（来源不给时缺省）。 */
  category?: string;
  /** 披露日期或时间，ISO 字符串（`YYYY-MM-DD` 或完整时间）。 */
  publishedAt: string;
  /** 原文链接（唯一出口，前端外链打开，不镜像正文）。 */
  url: string;
  /** 来源标识：financedb | sec-edgar | …。 */
  source: string;
  /** 降级标记：数据来自上游失败后的过期缓存时为 true。 */
  stale?: boolean;
}

/** 公告接口返回：列表 + 实际来源 + 观测时间，便于前端标注来源与延迟。 */
export interface FilingList {
  symbol: string;
  filings: Filing[];
  /** 实际命中的来源；全部失败时为 null。 */
  source: string | null;
  asOf: string;
  /** 全部来源不可用时的原因（无数据 / 上游不可用）。 */
  reason?: "no_key" | "unavailable" | "empty";
}

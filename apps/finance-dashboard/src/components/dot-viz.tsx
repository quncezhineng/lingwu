import type { CategorySlice } from "../data";
import { formatMoney } from "../lib/utils";

/** 近 12 个月余额走势：只用圆点的明暗表达变化，不画折线、不铺色块。 */
export function DotTrend({ trend }: { trend: number[] }) {
  return (
    <div className="flex flex-col items-end gap-2" role="img" aria-label="近 12 个月余额点状走势">
      <span className="text-[11px] tracking-[0.04em] text-muted-foreground">
        近 12 个月 · 余额走势
      </span>
      <div className="grid grid-flow-col grid-rows-5 gap-2" aria-hidden="true">
        {trend.map((level, col) =>
          Array.from({ length: 5 }, (_, row) => {
            const filled = row >= 5 - level;
            return (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: 装饰性固定网格，列/行索引即点位，顺序不变
                key={`${col}-${row}`}
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: filled ? "var(--primary)" : "#dcdcd5",
                  opacity: filled ? 0.35 + (row / 4) * 0.55 : 1,
                }}
              />
            );
          }),
        )}
      </div>
      <div className="flex w-full justify-between text-[11px] text-muted-foreground">
        <span className="num">01 月</span>
        <span className="num">12 月</span>
      </div>
    </div>
  );
}

/** 支出构成：每行十个点表示占比，替代大红大绿标签与粗进度条。 */
export function DotDistribution({ categories }: { categories: CategorySlice[] }) {
  return (
    <div className="flex flex-col gap-3">
      {categories.map((item) => {
        const filled = Math.max(1, Math.round(item.ratio * 10));
        return (
          <div
            key={item.name}
            className="grid grid-cols-[84px_minmax(0,1fr)_76px] items-center gap-3 text-[12px]"
          >
            <span className="truncate text-muted-foreground">{item.name}</span>
            <div className="flex items-center gap-1.5" aria-hidden="true">
              {Array.from({ length: 10 }, (_, index) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: 装饰性固定长度点位，索引即位置，顺序不变
                  key={index}
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: index < filled ? "var(--primary)" : "#e2e2db",
                    opacity: index < filled ? 0.35 + (index / 9) * 0.5 : 1,
                  }}
                />
              ))}
            </div>
            <span className="num text-right text-foreground">{formatMoney(item.amount)}</span>
          </div>
        );
      })}
    </div>
  );
}

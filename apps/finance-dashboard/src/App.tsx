import { CalendarDays, ChevronDown } from "lucide-react";
import { useState } from "react";
import { BillsTable } from "./components/bills-table";
import { DotDistribution, DotTrend } from "./components/dot-viz";
import { Sidebar } from "./components/sidebar";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import { MONTHS, type MonthKey } from "./data";
import { formatMoney } from "./lib/utils";

const NAV_TITLES: Record<string, string> = {
  overview: "财务总览",
  bills: "账单",
  budget: "预算",
  reports: "报表",
  accounts: "账户",
  savings: "储蓄目标",
  holdings: "投资持仓",
  categories: "分类管理",
  sync: "数据同步",
  preferences: "偏好设置",
};

const MONTH_ORDER: MonthKey[] = ["2026-12", "2026-11", "2026-10"];

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] tracking-[0.03em] text-muted-foreground/75">{label}</span>
      <span className="num text-[26px] font-semibold tracking-[-0.025em] text-foreground">
        {formatMoney(value)}
      </span>
    </div>
  );
}

export default function App() {
  const [active, setActive] = useState("overview");
  const [monthIndex, setMonthIndex] = useState(0);
  const monthKey = MONTH_ORDER[monthIndex];
  const summary = MONTHS[monthKey];
  const title = NAV_TITLES[active] ?? "财务总览";

  return (
    <div className="flex h-full min-h-screen bg-background">
      <div className="hidden md:flex">
        <Sidebar active={active} onSelect={setActive} />
      </div>

      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1120px] px-6 py-10 lg:px-14 xl:px-16">
          {/* 页头：仅靠留白分区，没有通栏分割线 */}
          <header className="flex h-8 items-center justify-between gap-4">
            <h1 className="text-[20px] font-medium tracking-[-0.02em] text-foreground">{title}</h1>
            <Button
              variant="outline"
              size="default"
              onClick={() => setMonthIndex((index) => (index + 1) % MONTH_ORDER.length)}
              aria-label={`切换月份，当前 ${summary.label}`}
              className="gap-2 text-[12px] text-foreground"
            >
              <CalendarDays size={16} strokeWidth={1.75} className="text-muted-foreground" />
              <span className="num">{summary.label}</span>
              <ChevronDown size={14} strokeWidth={1.75} className="text-muted-foreground" />
            </Button>
          </header>

          {/* 主余额：核心大数字独撑视觉重心，右侧只用点阵点缀 */}
          <section className="mt-10 flex flex-col gap-10 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex flex-col gap-2">
              <span className="text-[11px] tracking-[0.06em] text-muted-foreground/75">
                可用余额
              </span>
              <div className="num text-[60px] font-bold leading-[1.02] tracking-[-0.04em] text-foreground">
                {formatMoney(summary.balance)}
              </div>
              <span className="num text-[12px] text-muted-foreground/80">
                较上月{" "}
                <span className="font-medium text-foreground/75">
                  +{formatMoney(summary.delta)}
                </span>
                {" · "}已同步至 {summary.syncedAt}
              </span>
            </div>
            <DotTrend trend={summary.trend} />
          </section>

          {/* 收入 / 支出 / 储蓄：同一基线、克制字号，不套卡片与色块 */}
          <section className="mt-10 grid grid-cols-3 gap-4" aria-label="本月收支概览">
            <Metric label="本月收入" value={summary.income} />
            <Metric label="本月支出" value={summary.expense} />
            <Metric label="本月储蓄" value={summary.savings} />
          </section>

          {/* 卡片区：模块之间只用间距分区，不画分割线 */}
          <section className="mt-10 grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
            <BillsTable bills={summary.bills} />
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>支出构成</CardTitle>
                <span className="text-[12px] text-muted-foreground">占比</span>
              </CardHeader>
              <CardContent className="pt-3">
                <DotDistribution categories={summary.categories} />
                <div className="mt-4 flex items-baseline justify-between text-[11px] text-muted-foreground/75">
                  <span>本月合计</span>
                  <span className="num text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                    {formatMoney(summary.expense)}
                  </span>
                </div>
              </CardContent>
            </Card>
          </section>
        </div>
      </main>
    </div>
  );
}

import { ArrowUpRight } from "lucide-react";
import { type Bill, STATUS_DATE_LABEL, STATUS_TEXT } from "../data";
import { formatMoney } from "../lib/utils";
import { StatusBadge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

export function BillsTable({ bills }: { bills: Bill[] }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>近期账单</CardTitle>
        <Button variant="ghost" size="sm" className="gap-1 px-2 text-[12px]">
          全部账单
          <ArrowUpRight size={14} strokeWidth={1.75} />
        </Button>
      </CardHeader>
      <CardContent className="pt-3">
        <ul className="flex flex-col" aria-label="账单列表">
          {bills.map((bill) => (
            <li
              key={bill.id}
              className="grid grid-cols-[68px_minmax(0,1fr)_72px_104px] items-center gap-3 rounded-md px-2 py-3 transition-colors hover:bg-muted/60"
            >
              <StatusBadge tone={bill.status}>{STATUS_TEXT[bill.status]}</StatusBadge>

              {/* 主信息 + 次要渠道：字号与透明度拉开两级 */}
              <div className="flex min-w-0 flex-col gap-1">
                <span className="truncate text-[13px] font-medium text-foreground">
                  {bill.title}
                </span>
                <span className="truncate text-[11px] text-muted-foreground/80">
                  {bill.category} · {bill.method}
                </span>
              </div>

              {/* 到期 / 扣款 / 结算日：日期数字主、语义标签次 */}
              <div className="flex flex-col items-end gap-0.5">
                <span className="num text-[12px] text-foreground/80">{bill.dueDate}</span>
                <span className="text-[10px] tracking-[0.04em] text-muted-foreground/60">
                  {STATUS_DATE_LABEL[bill.status]}
                </span>
              </div>

              <span className="num text-right text-[14px] font-semibold tracking-[-0.01em] text-foreground">
                {formatMoney(bill.amount, true)}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

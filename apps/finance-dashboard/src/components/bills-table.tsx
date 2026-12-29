import { ArrowUpRight } from "lucide-react";
import { STATUS_TEXT, type Bill } from "../data";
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
        <div className="flex flex-col" role="list" aria-label="账单列表">
          {bills.map((bill) => (
            <div
              key={bill.id}
              role="listitem"
              className="grid grid-cols-[76px_minmax(0,1fr)_52px_104px] items-center gap-3 rounded-md px-2 py-3 transition-colors hover:bg-muted/60"
            >
              <StatusBadge tone={bill.status}>{STATUS_TEXT[bill.status]}</StatusBadge>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="truncate text-[13px] text-foreground">{bill.title}</span>
                <span className="truncate text-[11px] text-muted-foreground">{bill.category}</span>
              </div>
              <span className="num text-right text-[12px] text-muted-foreground">{bill.date}</span>
              <span className="num text-right text-[13px] font-medium text-foreground">
                {formatMoney(bill.amount, true)}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

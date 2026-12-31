import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { cn } from "../lib/utils";
import {
  IconAccounts,
  IconBills,
  IconBudget,
  IconCategories,
  IconHoldings,
  IconOverview,
  IconPreferences,
  IconReports,
  IconSavings,
  IconSync,
  type NavIcon,
} from "./icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";

interface NavItem {
  id: string;
  label: string;
  icon: NavIcon;
}

interface NavGroup {
  id: string;
  title: string;
  defaultOpen: boolean;
  items: NavItem[];
}

const GROUPS: NavGroup[] = [
  {
    id: "workspace",
    title: "工作台",
    defaultOpen: true,
    items: [
      { id: "overview", label: "总览", icon: IconOverview },
      { id: "bills", label: "账单", icon: IconBills },
      { id: "budget", label: "预算", icon: IconBudget },
      { id: "reports", label: "报表", icon: IconReports },
    ],
  },
  {
    id: "assets",
    title: "资产",
    defaultOpen: true,
    items: [
      { id: "accounts", label: "账户", icon: IconAccounts },
      { id: "savings", label: "储蓄目标", icon: IconSavings },
      { id: "holdings", label: "投资持仓", icon: IconHoldings },
    ],
  },
  {
    id: "settings",
    title: "设置",
    defaultOpen: false,
    items: [
      { id: "categories", label: "分类管理", icon: IconCategories },
      { id: "sync", label: "数据同步", icon: IconSync },
      { id: "preferences", label: "偏好设置", icon: IconPreferences },
    ],
  },
];

const ICON_PROPS = { strokeWidth: 1.6 } as const;

export function Sidebar({ active, onSelect }: { active: string; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(GROUPS.map((group) => [group.id, group.defaultOpen])),
  );

  return (
    <aside
      className="flex h-full w-[224px] shrink-0 flex-col bg-[var(--sidebar)] px-3 py-4"
      aria-label="主导航"
    >
      {/* 品牌：无边框，靠对齐与留白建立位置 */}
      <div className="flex h-8 items-center gap-2 px-2">
        <div
          className="grid h-6 w-6 shrink-0 grid-cols-2 place-items-center gap-[3px] rounded-md bg-primary"
          aria-hidden="true"
        >
          <span className="h-1 w-1 rounded-full bg-white" />
          <span className="h-1 w-1 rounded-full bg-white/70" />
          <span className="h-1 w-1 rounded-full bg-white/70" />
          <span className="h-1 w-1 rounded-full bg-white" />
        </div>
        <span className="text-[14px] font-medium tracking-[-0.01em]">灵悟</span>
      </div>

      <nav className="mt-8 flex flex-1 flex-col gap-4" aria-label="功能分组">
        {GROUPS.map((group) => {
          const isOpen = open[group.id] ?? false;
          return (
            <Collapsible
              key={group.id}
              open={isOpen}
              onOpenChange={(value) => setOpen((prev) => ({ ...prev, [group.id]: value }))}
            >
              <CollapsibleTrigger className="flex h-8 w-full items-center justify-between rounded-md px-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
                <span>{group.title}</span>
                <ChevronDown
                  {...ICON_PROPS}
                  size={14}
                  className={cn("transition-transform duration-150", !isOpen && "-rotate-90")}
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 flex flex-col gap-2 pl-3">
                {group.items.map((item) => {
                  const selected = active === item.id;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={selected ? "page" : undefined}
                      onClick={() => onSelect(item.id)}
                      className={cn(
                        "flex h-8 items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        selected
                          ? "bg-accent font-medium text-accent-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      <Icon
                        size={16}
                        {...ICON_PROPS}
                        className={cn(
                          "shrink-0",
                          selected ? "text-primary" : "text-muted-foreground",
                        )}
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </nav>

      {/* 账本归属：与导航同一条 12px 左基线，无分割线 */}
      <div className="flex items-center gap-2 px-2 py-1">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-medium text-foreground">
          林
        </span>
        <div className="min-w-0">
          <div className="truncate text-[12px] font-medium text-foreground">林予安</div>
          <div className="truncate text-[11px] text-muted-foreground">个人账本</div>
        </div>
      </div>
    </aside>
  );
}

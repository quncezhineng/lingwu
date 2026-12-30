import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 text-[12px] leading-none text-muted-foreground",
  {
    variants: {
      tone: {
        settled: "text-[#4f6357]",
        scheduled: "text-[#6b6b66]",
        due: "text-[#8a665c]",
      },
    },
    defaultVariants: {
      tone: "scheduled",
    },
  },
);

const dotVariants = cva("h-1.5 w-1.5 shrink-0 rounded-full", {
  variants: {
    tone: {
      settled: "bg-[#6f9a80]",
      scheduled: "bg-[#a8a8a1]",
      due: "bg-[#c08b7d]",
    },
  },
  defaultVariants: {
    tone: "scheduled",
  },
});

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function StatusBadge({ className, tone, children, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} {...props}>
      <span className={cn(dotVariants({ tone }))} aria-hidden="true" />
      {children}
    </span>
  );
}

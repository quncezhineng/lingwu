import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 text-[12px] leading-none text-muted-foreground",
  {
    variants: {
      tone: {
        settled: "text-[#556a5d]",
        scheduled: "text-[#706f6a]",
        due: "text-[#8d6d64]",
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
      settled: "bg-[#7f9d8a]",
      scheduled: "bg-[#b0afa9]",
      due: "bg-[#bd9387]",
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

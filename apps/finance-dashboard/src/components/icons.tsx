import type { ReactElement, ReactNode } from "react";

/**
 * 导航图标：手绘扁平几何图形，替代 lucide 通用占位图标。
 * 统一 24 视窗、单色描边（currentColor）、1.6 线宽与圆头端点，
 * 保证与全站细线排版一致；密集点位用实心小圆点区分层级。
 */
export interface NavIconProps {
  size?: number;
  strokeWidth?: number;
  className?: string;
}

export type NavIcon = (props: NavIconProps) => ReactElement;

function Glyph({
  size = 16,
  strokeWidth = 1.6,
  className,
  children,
}: NavIconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** 总览：四宫格窗口，左上角实心点作为视觉锚 */
export function IconOverview(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
      <path d="M3.5 12h17M12 3.5v17" />
      <circle cx="7.8" cy="7.8" r="1.4" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

/** 账单：锯齿形底边的票据 */
export function IconBills(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M5 3.5h14v16.2l-2.8-1.4-2.8 1.4-2.8-1.4-2.8 1.4-2.8-1.4z" />
      <path d="M8.5 8h7M8.5 11.2h7" />
    </Glyph>
  );
}

/** 预算：半环刻度盘与指针 */
export function IconBudget(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M4 15.5a8 8 0 0 1 16 0" />
      <path d="M12 15.5l3.4-4.7" />
      <circle cx="12" cy="15.5" r="1.1" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

/** 报表：基线 + 三根高低不同的柱 */
export function IconReports(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M3.5 20.5h17" />
      <path d="M7.5 20.5V12M12 20.5V6.5M16.5 20.5V15" />
    </Glyph>
  );
}

/** 账户：银行卡，含磁条与卡号片段 */
export function IconAccounts(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
      <path d="M3.5 10h17" />
      <path d="M7 14.5h3.5" />
    </Glyph>
  );
}

/** 储蓄目标：同心靶环 */
export function IconSavings(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.6" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

/** 投资持仓：一对 K 线蜡烛 */
export function IconHoldings(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M8 3.5v3.2M8 17.3v3.2" />
      <rect x="6" y="6.7" width="4" height="10.6" rx="1.2" />
      <path d="M16 5.5v3.2M16 15.8v3.2" />
      <rect x="14" y="8.7" width="4" height="7.1" rx="1.2" />
    </Glyph>
  );
}

/** 分类管理：带点位前缀的分类清单 */
export function IconCategories(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <circle cx="5.3" cy="7" r="1.3" fill="currentColor" stroke="none" />
      <path d="M9.5 7h9.5" />
      <circle cx="5.3" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <path d="M9.5 12h6.5" />
      <circle cx="5.3" cy="17" r="1.3" fill="currentColor" stroke="none" />
      <path d="M9.5 17h9.5" />
    </Glyph>
  );
}

/** 数据同步：一进一出双向箭头 */
export function IconSync(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M4 9.5h11.5" />
      <path d="M12.8 6.8 15.6 9.5 12.8 12.2" />
      <path d="M20 14.5H8.5" />
      <path d="M11.2 11.8 8.4 14.5 11.2 17.2" />
    </Glyph>
  );
}

/** 偏好设置：双滑杆 */
export function IconPreferences(props: NavIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M4 7.5h4.2M12.6 7.5H20" />
      <circle cx="10.4" cy="7.5" r="2" />
      <path d="M4 16.5h7.2M15.6 16.5H20" />
      <circle cx="13.4" cy="16.5" r="2" />
    </Glyph>
  );
}

export type MonthKey = "2026-12" | "2026-11" | "2026-10";
export type BillStatus = "settled" | "scheduled" | "due";

export interface Bill {
  id: string;
  title: string;
  category: string;
  status: BillStatus;
  /** 发生 / 记账日 */
  date: string;
  /** 结算、扣款或到期的实际日期 */
  dueDate: string;
  /** 支付渠道，避免列表出现空泛占位文本 */
  method: string;
  amount: number;
}

export interface CategorySlice {
  name: string;
  amount: number;
  ratio: number;
}

export interface MonthSummary {
  label: string;
  balance: number;
  income: number;
  expense: number;
  savings: number;
  delta: number;
  syncedAt: string;
  /** 12 个月余额水平（1-5），用于克制的点状走势图 */
  trend: number[];
  categories: CategorySlice[];
  bills: Bill[];
}

export const STATUS_TEXT: Record<BillStatus, string> = {
  settled: "已结算",
  scheduled: "待扣款",
  due: "待付款",
};

/** 每个状态对应日期列的业务语义，让列表日期不再是一个孤立数字 */
export const STATUS_DATE_LABEL: Record<BillStatus, string> = {
  settled: "结算日",
  scheduled: "扣款日",
  due: "到期日",
};

export const MONTHS: Record<MonthKey, MonthSummary> = {
  "2026-12": {
    label: "2026 年 12 月",
    balance: 128460.0,
    income: 29800.0,
    expense: 12448.0,
    savings: 8500.0,
    delta: 5212.0,
    syncedAt: "12 月 28 日",
    trend: [1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5],
    categories: [
      { name: "居住与物业", amount: 6800, ratio: 0.55 },
      { name: "投资定投", amount: 2000, ratio: 0.16 },
      { name: "日常消费", amount: 1920, ratio: 0.15 },
      { name: "交通出行", amount: 980, ratio: 0.08 },
      { name: "订阅服务", amount: 748, ratio: 0.06 },
    ],
    bills: [
      {
        id: "b1",
        title: "招商银行信用卡 · 12 月账单",
        category: "日常消费",
        status: "settled",
        date: "12/28",
        dueDate: "12/28",
        method: "招商银行信用卡",
        amount: -3420.0,
      },
      {
        id: "b2",
        title: "沪深300 ETF 定投 · 华夏基金",
        category: "投资定投",
        status: "settled",
        date: "12/25",
        dueDate: "12/25",
        method: "天天基金",
        amount: -2000.0,
      },
      {
        id: "b3",
        title: "薪资入账 · 群策智能",
        category: "薪资收入",
        status: "settled",
        date: "12/20",
        dueDate: "12/20",
        method: "招商银行 · 工资卡",
        amount: 24800.0,
      },
      {
        id: "b17",
        title: "视频会员 · 年度续费",
        category: "订阅服务",
        status: "scheduled",
        date: "12/18",
        dueDate: "01/05",
        method: "支付宝 · 免密支付",
        amount: -258.0,
      },
      {
        id: "b4",
        title: "房租 · 静安公寓",
        category: "居住与物业",
        status: "settled",
        date: "12/15",
        dueDate: "12/15",
        method: "银行转账",
        amount: -6800.0,
      },
      {
        id: "b6",
        title: "储蓄目标 · 定期转入",
        category: "储蓄计划",
        status: "settled",
        date: "12/05",
        dueDate: "12/05",
        method: "招商银行",
        amount: 5000.0,
      },
      {
        id: "b5",
        title: "云服务订阅 · Render Pro",
        category: "订阅服务",
        status: "due",
        date: "12/30",
        dueDate: "01/02",
        method: "招商银行信用卡",
        amount: -228.0,
      },
    ],
  },
  "2026-11": {
    label: "2026 年 11 月",
    balance: 123248.0,
    income: 28600.0,
    expense: 11880.0,
    savings: 8000.0,
    delta: 4310.0,
    syncedAt: "11 月 30 日",
    trend: [1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4],
    categories: [
      { name: "居住与物业", amount: 6800, ratio: 0.57 },
      { name: "投资定投", amount: 2000, ratio: 0.17 },
      { name: "日常消费", amount: 1740, ratio: 0.15 },
      { name: "交通出行", amount: 760, ratio: 0.06 },
      { name: "订阅服务", amount: 580, ratio: 0.05 },
    ],
    bills: [
      {
        id: "b7",
        title: "招商银行信用卡 · 11 月账单",
        category: "日常消费",
        status: "settled",
        date: "11/28",
        dueDate: "11/28",
        method: "招商银行信用卡",
        amount: -3180.0,
      },
      {
        id: "b8",
        title: "沪深300 ETF 定投 · 华夏基金",
        category: "投资定投",
        status: "settled",
        date: "11/25",
        dueDate: "11/25",
        method: "天天基金",
        amount: -2000.0,
      },
      {
        id: "b9",
        title: "薪资入账 · 群策智能",
        category: "薪资收入",
        status: "settled",
        date: "11/20",
        dueDate: "11/20",
        method: "招商银行 · 工资卡",
        amount: 23600.0,
      },
      {
        id: "b10",
        title: "房租 · 静安公寓",
        category: "居住与物业",
        status: "settled",
        date: "11/15",
        dueDate: "11/15",
        method: "银行转账",
        amount: -6800.0,
      },
      {
        id: "b11",
        title: "储蓄目标 · 定期转入",
        category: "储蓄计划",
        status: "settled",
        date: "11/05",
        dueDate: "11/05",
        method: "招商银行",
        amount: 5000.0,
      },
    ],
  },
  "2026-10": {
    label: "2026 年 10 月",
    balance: 118938.0,
    income: 27400.0,
    expense: 11260.0,
    savings: 7500.0,
    delta: 3860.0,
    syncedAt: "10 月 31 日",
    trend: [1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4],
    categories: [
      { name: "居住与物业", amount: 6800, ratio: 0.6 },
      { name: "投资定投", amount: 2000, ratio: 0.18 },
      { name: "日常消费", amount: 1520, ratio: 0.14 },
      { name: "交通出行", amount: 620, ratio: 0.05 },
      { name: "订阅服务", amount: 320, ratio: 0.03 },
    ],
    bills: [
      {
        id: "b12",
        title: "招商银行信用卡 · 10 月账单",
        category: "日常消费",
        status: "settled",
        date: "10/28",
        dueDate: "10/28",
        method: "招商银行信用卡",
        amount: -2960.0,
      },
      {
        id: "b13",
        title: "沪深300 ETF 定投 · 华夏基金",
        category: "投资定投",
        status: "settled",
        date: "10/25",
        dueDate: "10/25",
        method: "天天基金",
        amount: -2000.0,
      },
      {
        id: "b14",
        title: "薪资入账 · 群策智能",
        category: "薪资收入",
        status: "settled",
        date: "10/20",
        dueDate: "10/20",
        method: "招商银行 · 工资卡",
        amount: 22400.0,
      },
      {
        id: "b15",
        title: "房租 · 静安公寓",
        category: "居住与物业",
        status: "settled",
        date: "10/15",
        dueDate: "10/15",
        method: "银行转账",
        amount: -6800.0,
      },
      {
        id: "b16",
        title: "储蓄目标 · 定期转入",
        category: "储蓄计划",
        status: "settled",
        date: "10/05",
        dueDate: "10/05",
        method: "招商银行",
        amount: 5000.0,
      },
    ],
  },
};

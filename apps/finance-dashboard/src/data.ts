export type MonthKey = "2026-12" | "2026-11" | "2026-10";
export type BillStatus = "settled" | "scheduled" | "due";

export interface Bill {
  id: string;
  title: string;
  category: string;
  status: BillStatus;
  date: string;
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
        amount: -3420.0,
      },
      {
        id: "b2",
        title: "沪深300 ETF 定投 · 华夏基金",
        category: "投资定投",
        status: "settled",
        date: "12/25",
        amount: -2000.0,
      },
      {
        id: "b3",
        title: "薪资入账 · 群策智能",
        category: "薪资收入",
        status: "settled",
        date: "12/20",
        amount: 24800.0,
      },
      {
        id: "b4",
        title: "房租 · 静安公寓",
        category: "居住与物业",
        status: "settled",
        date: "12/15",
        amount: -6800.0,
      },
      {
        id: "b5",
        title: "云服务订阅 · Render Pro",
        category: "订阅服务",
        status: "due",
        date: "12/30",
        amount: -228.0,
      },
      {
        id: "b6",
        title: "储蓄目标 · 定期转入",
        category: "储蓄计划",
        status: "settled",
        date: "12/05",
        amount: 5000.0,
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
        amount: -3180.0,
      },
      {
        id: "b8",
        title: "沪深300 ETF 定投 · 华夏基金",
        category: "投资定投",
        status: "settled",
        date: "11/25",
        amount: -2000.0,
      },
      {
        id: "b9",
        title: "薪资入账 · 群策智能",
        category: "薪资收入",
        status: "settled",
        date: "11/20",
        amount: 23600.0,
      },
      {
        id: "b10",
        title: "房租 · 静安公寓",
        category: "居住与物业",
        status: "settled",
        date: "11/15",
        amount: -6800.0,
      },
      {
        id: "b11",
        title: "储蓄目标 · 定期转入",
        category: "储蓄计划",
        status: "settled",
        date: "11/05",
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
        amount: -2960.0,
      },
      {
        id: "b13",
        title: "沪深300 ETF 定投 · 华夏基金",
        category: "投资定投",
        status: "settled",
        date: "10/25",
        amount: -2000.0,
      },
      {
        id: "b14",
        title: "薪资入账 · 群策智能",
        category: "薪资收入",
        status: "settled",
        date: "10/20",
        amount: 22400.0,
      },
      {
        id: "b15",
        title: "房租 · 静安公寓",
        category: "居住与物业",
        status: "settled",
        date: "10/15",
        amount: -6800.0,
      },
      {
        id: "b16",
        title: "储蓄目标 · 定期转入",
        category: "储蓄计划",
        status: "settled",
        date: "10/05",
        amount: 5000.0,
      },
    ],
  },
};

/// <reference types="@tarojs/taro" />

/** 构建时由 Taro defineConstants 注入的后端地址（见 config/index.ts）。 */
declare const __API_URL__: string;

declare namespace NodeJS {
  interface ProcessEnv {
    NODE_ENV: "development" | "production";
    /** 当前构建的平台 */
    TARO_ENV:
      | "weapp"
      | "swan"
      | "alipay"
      | "h5"
      | "rn"
      | "tt"
      | "quickapp"
      | "qq"
      | "jd"
      | "harmony";
  }
}

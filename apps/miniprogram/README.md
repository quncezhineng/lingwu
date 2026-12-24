# LingWu 微信小程序

`apps/miniprogram` 是灵悟的微信小程序客户端，基于 Taro 4（React + TypeScript + webpack5）。

## 当前范围

- 微信一键登录（`Taro.login()` → `POST /api/auth/wechat/login`）
- 会话令牌存储、401 自动回到登录页、退出登录
- 会话列表抽屉：加载 `/api/copilotkit/threads`、切换历史会话、新建对话、账号信息与退出登录
- 对话页：
  - 历史消息分页加载（`/api/conversation/threads/:threadId/messages?limit=30&before=...`）
  - 发送消息：有历史时先拉完整上下文 `/context`，再 `POST /api/copilotkit/agent/default/run`
  - 实时流式回复：基于 `wx.request` 分块传输（`enableChunked` + `onChunkReceived`）订阅 `GET /api/conversation/stream/:threadId`，支持心跳看门狗、断线指数退避重连、从 `after` / `Last-Event-ID` 游标续传
  - 流式草稿与已持久化历史合并展示，回复结束后刷新尾页对账
  - 首轮消息自动命名新会话（`POST /api/conversation/threads/:threadId/name`，绕开小程序 `wx.request` 不支持 PATCH 的限制）

## 开发与构建

```bash
# 监听构建（输出到 apps/miniprogram/dist）
pnpm dev:miniprogram

# 生产构建；TARO_APP_API_URL 指定后端地址（默认 http://127.0.0.1:8787）
TARO_APP_API_URL=https://api.example.com pnpm build:miniprogram

# 类型检查
pnpm --dir apps/miniprogram typecheck

# 小程序流式解析 / 历史合并单测（根目录执行）
pnpm test
```

构建完成后，用微信开发者工具导入 `apps/miniprogram` 目录（`project.config.json` 已指向 `dist/`）。本地联调时需要在开发者工具中勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」。

## 配置与限制

- **AppID**：`project.config.json` 里的 `appid` 目前是测试号 `touristappid`，正式开发需替换为自己的小程序 AppID。
- **后端地址**：构建时通过环境变量 `TARO_APP_API_URL` 注入（`config/index.ts` → `__API_URL__`）。
- **服务端开关**：后端需配置 `WECHAT_APP_ID` / `WECHAT_APP_SECRET`，否则登录页显示「未开启微信登录」；对话需要后端已配置可用模型。
- **域名白名单**：开发阶段 `project.config.json` 关闭了 `urlCheck`；真机预览与上线要求后端域名为 HTTPS 且已备案，并在小程序后台配置 request 合法域名。
- **基础库版本**：流式回复依赖分块传输（`enableChunked`），要求微信基础库 ≥ 2.20.2；低版本会提示升级微信。
- **展示范围**：当前只渲染文本消息（工具调用结果与附件不展开），富文本 / 图片等留待后续迭代。

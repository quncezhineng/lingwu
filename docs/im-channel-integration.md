# InvstBot「管理 IM 通知渠道」可移植集成计划

仓库：`benking007/ai-agent-platform`  
源码真相：`/agent/repos/ai-agent-platform`（后端现归属 `services/invstbot`，前端 `apps/mybot-web`）  
撰写日期：2026-12-22（Asia/Shanghai）  
范围：只读代码与文档；未改产品代码、未部署、未读生产库或密钥值。  
线上：尝试读取 `https://invstbot.ai` 返回 403，管理界面以仓库代码为准。`https://invstbot.com` 在既有产品文档中出现，本文不把它当作已核验的管理页。

本文给另一支产品团队：按同样能力实现「账号级 IM 通知渠道」。凡代码里没有的行为，一律标明「代码未实现」，不补写。

---

## 1. 这项能力在本产品里是什么

### 1.1 产品名称与入口

用户可见文案是 **「管理 IM 通知渠道」**（英文 *Manage IM channels*），不是运营后台里的「IM 渠道管理」。

| 入口 | 文件 | 行为 |
|---|---|---|
| 左下角账号菜单 | `/agent/repos/ai-agent-platform/apps/mybot-web/src/components/BotRail.jsx` 约 486、498 行 | 打开懒加载对话框，标题 `schedule.manageChannels` |
| 例行任务 / 自动化编辑器 | `/agent/repos/ai-agent-platform/apps/mybot-web/src/features/automations/components/AutomationEditorDialog.jsx`、`NotifyChannelSelect.jsx` | 「管理通知渠道」打开同一套 `ChannelsDialog` |
| 对话框壳 | `/agent/repos/ai-agent-platform/apps/mybot-web/src/features/automations/components/ChannelsDialog.jsx` | 标题「消息通知」，说明渠道属于当前账号、所有 bot 与自动化共用 |
| 真正的设置页 | `/agent/repos/ai-agent-platform/apps/mybot-web/src/features/automations/components/ChannelSettings.jsx` | 六张平台卡片：配置、扫码/连接、测试、启用、设默认、解绑 |

文案键：

```380:383:apps/mybot-web/src/lib/i18n.js
  'schedule.channels': '通知渠道',
  'schedule.manageChannels': '管理 IM 通知渠道',
  'schedule.mybot': '当前机器人',
  'schedule.channelNote': '通知渠道属于当前账号，所有机器人和例行任务共用。',
```

管理后台 **没有** 按用户维护 IM 渠道的页面。`/agent/repos/ai-agent-platform/apps/mybot-web/src/features/admin/RuntimePanel.jsx` 只有全局「通知投递」策略（重试次数、跨渠道回退等），不创建用户渠道。

### 1.2 用户能做什么

对当前登录账号：

1. 为每个平台最多建 **一条** 渠道（库约束 `UNIQUE (user_id, platform)`）。
2. 填写或扫码写入凭据与接收目标。
3. 发一条测试消息（`POST .../test`，即使渠道当前关闭也会投递，`ignore_enabled=True`）。
4. 打开/关闭「接收消息通知」（`enabled`）。未配置完成时开关禁用。
5. 把一条已启用渠道设为默认（`is_default`）。
6. 解除绑定（微信 / 飞书 OAuth 等有 binding 行的平台）。

界面 **没有**「删除整条渠道」按钮；后端也 **没有** `DELETE /api/channels/{id}`。

### 1.3 代码实际支持的平台

后端合法平台：

```45:46:services/invstbot/app/notify.py
Platform = Literal["wechat", "feishu", "dingtalk", "email", "qq", "telegram"]
VALID_PLATFORMS = frozenset({"wechat", "feishu", "dingtalk", "email", "qq", "telegram"})
```

前端目录同样六项（`channelUtils.js` 的 `PLATFORMS`）：微信、飞书、钉钉、邮件、QQ、Telegram。

其中 **IM**（即时通讯）在 bot 发送工具里是五家，邮件单独走平台邮箱：

```22:22:services/invstbot/app/mybot_messaging.py
IM_PLATFORMS = ("wechat", "feishu", "dingtalk", "qq", "telegram")
```

| 平台 | 连接方式（代码现状） | 出站 | 入站对话 |
|---|---|---|---|
| 微信 `wechat` | iLink 全局 bot + 用户扫码绑定 | 文本；依赖 30 分钟 `context_token` | 轮询只刷新 context，**不**把用户消息交给 InvstBot agent |
| 飞书 `feishu` | `mode=webhook` 自定义机器人，或 `mode=app_oauth` 自建应用 | 文本 | **无** 事件订阅 / 入站 webhook |
| 钉钉 `dingtalk` | 仅 `mode=webhook` | 文本 | **无** |
| QQ `qq` | 官方机器人 HTTP；可扫码拿 AppID/Secret | 群或单聊文本（主动消息，无 `msg_id`） | 可选 WebSocket 监听，但是独立 LLM 短回复，**不**进 `mybot_run` |
| Telegram `telegram` | 用户自己的 Bot Token + `getUpdates` 识别 chat | HTML 文本，4096 分段 | 连接时读 updates；**无**常驻入站对话 |
| 邮件 `email` | 用户 SMTP | 纯文本 | 不适用 |

工作流契约里的通知渠道 **没有 Telegram**：

```408:415:services/invstbot/contracts/workflow-node-contract.json
  "notify_channels": [
    "wechat",
    "feishu",
    "dingtalk",
    "email",
    "qq",
    "mybot"
  ],
```

`mybot` 不是 IM：命中后往当前 bot 会话插一条摘要，不走适配器（ADR `/agent/repos/ai-agent-platform/services/invstbot/docs/adr/0006-workflow-notify-mybot-channel.md`）。

### 1.4 明确不在范围内

- 连接器市场里的「钉钉办公」OAuth/MCP（日历、文档等）。那是 `/api/connectors`，与通知 webhook 不是同一套。
- 盯盘宝 / Skill 安装身份：`channel_identity.py`、`channel_claim.py`、`ext_channel_*` 表。名字带 channel，但是安装认领，不是 IM。
- 例行任务入站 webhook：`/api/v1/hooks/routines/{hook_id}`（`routine_webhooks.py`）。那是外部系统触发任务，不是 IM 平台回调。
- 管理后台代用户配置渠道。
- 图片、文件、卡片、Markdown 富文本出站（各适配器当前都发纯文本或 Telegram HTML 转义文本）。
- 把 IM 会话映射成 InvstBot 的 bot 线程并跑完整 agent turn。代码没有这条主路径。
- 旧表 `message_channel` 与 `PUT /api/channels/{type}`：兼容占位，正式读写在 `notification_*`。
- `apps/myfund-web` 的「消息渠道」页：myfund 产品面，InvstBot 用 `mybot-web`。

### 1.5 出站会从哪里被调用

| 调用方 | 文件 | 用途 |
|---|---|---|
| 自动化跑完 | `automation_runner.py` | 按任务 `notify_channel` 投递；`mybot` 走会话摘要 |
| Bot 例行任务成功 | `mybot_wake.py` | `kind=mybot_schedule_success`，幂等键 `mybot_schedule:{run_id}` |
| 工作流 notify 节点 | `workflow/nodes/notify.py`、`workflow_signals.py` | 图上的通知节点 |
| 构建服务 | `build_service.py` | 构建相关通知 |
| Bot 工具 | `mybot_messaging.py` | 用户明确要求时 `send_im_message` |
| 设置页测试 | `notify.py` `test_channel` | `kind=test` |

决策链（未指定 `channel_id` 时）：任务指定平台 → 用户默认渠道 → `MYFUND_NOTIFY_CHANNEL_PRIORITY` 中第一个已启用渠道 → `no_channel`。跨平台回退默认关闭。

---

## 2. 架构

### 2.1 组件

```
浏览器 mybot-web
  BotRail / ChannelsDialog / ChannelSettings
       |  JWT  Authorization: Bearer
       v
FastAPI  services/invstbot
  notify.router     /api/channels*     正式 CRUD / 绑定 / 测试
  channels.router   PUT /api/channels/{type}   旧占位
  api_versioning    /api/v1/channels  别名到 /api/channels
       |
       +-- notification_channel / notification_binding / notification_outbox
       +-- secret_store  AES-GCM（口令 MYFUND_KEY_ENC_KEY）
       +-- AdapterRegistry
             email | feishu | dingtalk | wechat | qq | telegram
       |
  combined/control 进程后台：
       notification_retry_loop
       WechatIlinkAdapter.start  （getupdates 轮询）
       可选 run_qq_listener      （MYFUND_QQ_LISTENER=on|1）
```

角色拆分（`main.py`）：`api` 进程不跑调度、监听、重试；`combined` / `control` 才启动微信轮询、QQ 监听、outbox 重试。产品按 **单进程** 设计（`WORKERS>1` 会拒绝启动）。

### 2.2 出站消息流

1. 业务方调用 `send_notification(...)`。
2. 解析目标渠道与 binding 列表（邮件可多收件人；IM 只取第一条 binding，没有 binding 时仍可按 config 发送，例如飞书/钉钉 webhook、Telegram `chatId`、QQ 的 group/user openid）。
3. 幂等键 = SHA-256(`{base}:{channel_id}:{binding_id或0}`)。已存在则返回旧 outbox 状态，不再发送。
4. 插入 `notification_outbox`，状态 `pending`。
5. `_claim_outbox_delivery`：把行改成 `delivering` 并 **先提交**，再调适配器。进程在发送途中崩溃时，启动函数 `settle_interrupted_deliveries` 把残留 `delivering` 标成 `outcome_unknown`，**不会自动重发**。
6. 适配器 `send(channel, binding, message)`。
7. 成功 → `sent`；微信窗口过期 → `expired`（不重试）；其它失败且未达 `max_attempts` → 回到 `pending` 并设 `next_attempt_at`（指数退避）；否则 `failed`。
8. 重试 worker 只打 **原来的** channel/binding；渠道已关或 binding 已删则标失败。

同步路径：`send_notification` 在请求/任务线程里立刻尝试投递；失败且可重试的行留给 `notification_retry_loop`。

### 2.3 入站：本产品实际有什么

用户任务描述里的「inbound webhook 或长连接 → session/thread 映射 → agent turn」**不是**当前 InvstBot IM 渠道的主能力。代码现状：

| 通道 | 入站机制 | 之后做什么 |
|---|---|---|
| 微信 | 进程内每 5 秒 `POST {ilink}/ilink/bot/getupdates` | `ingest_updates` 只保存 `from_user_id` → `context_token`（内存，TTL 30 分钟）。**不**创建会话、**不**调用 `_execute_mybot_run` |
| Telegram | 仅在设置页轮询 `getUpdates` 以识别 chat | 写入 `config.chatId`；消费 offset。无常驻对话循环 |
| 飞书 / 钉钉 | 无事件回调路由 | 无 |
| QQ | 可选网关 WebSocket | `qq_listener.py`：群 @、单聊、入群欢迎 → 一次无工具的 `chat_completion` → 被动回复（带 `msg_id`/`event_id`）。**不**走 bot 工具与审批 |
| 飞书 OAuth | `GET /api/channels/feishu/callback` | 只完成绑定，不是消息入站 |

因此：移植「管理 IM 渠道」时，应先做成 **账号绑定 + 可靠出站**。若新产品要「在微信/飞书里跟 agent 对话」，那是本仓库尚未实现的增量，需要另做入站验签、会话映射和 turn 调度。

QQ 监听还有硬编码：`CHANNEL_ID = 12`、`OWNER_ID = 15`，只加载这一条已启用 QQ 渠道。这是单租户遗留，不能当作多用户入站方案。

### 2.4 多租户与账号绑定

- 渠道行属于 `user_id`。所有读写（除飞书 OAuth 回调）都经 `get_current_user`，按 `id AND user_id` 加载；别人的渠道返回 404。
- 同一用户每个 `platform` 一条渠道。Bot 工具文案写明：IM 连接属于账号，不属于某个 bot。
- 绑定表把平台侧身份挂到渠道上：微信 `ilink_user_id`、飞书 `open_id`、邮件收件地址、QQ 群 openid。Telegram 连接成功后主要写在 `config.chatId`，连接流程 **没有** 插入 `notification_binding`。
- 微信 bot token 是 **全局** 的（一个 iLink bot 服务多个用户），不是每用户一份。
- QQ / Telegram / 飞书应用凭据存在 **该用户渠道的 config** 里（可被环境变量回退，见第 6 节）。

### 2.5 启用 / 停用

- 创建时默认 `enabled=1`。
- 前端开关：`PATCH {enabled}`。未配置完成不能打开。
- `send_notification` 默认跳过 `enabled=0`；测试接口传 `ignore_enabled=True`。
- Bot 工具要求 `enabled` 且 `_configured(...)`。
- 关闭渠道不会删除 config 或 binding。
- 解绑只删 `notification_binding` 行，**不**清 config 里的 `ilink_user_id` / `chatId` 等字段。微信发送在没有 binding 时仍会读 `config.ilink_user_id`。移植时应把「解绑」做成同时清 config 目标，或明确文档化这一缺口。

---

## 3. 数据模型

正式三表 + outbox。MySQL 与 SQLite 语义相同。下面摘 MySQL。

### 3.1 `notification_channel`

```730:745:services/invstbot/app/schema_mysql.py
CREATE TABLE IF NOT EXISTS notification_channel (
    id         BIGINT NOT NULL AUTO_INCREMENT,
    user_id    BIGINT NOT NULL,
    platform   VARCHAR(32) NOT NULL CHECK (platform IN (
                   'wechat','feishu','dingtalk','email','qq','telegram'
               )),
    enabled    TINYINT(1) NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    is_default TINYINT(1) NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    config     TEXT NOT NULL,
    created_at {TS},
    updated_at {TS},
    PRIMARY KEY (id),
    UNIQUE KEY uq_notification_channel_user_platform (user_id, platform),
    KEY idx_notification_channel_user (user_id),
    CONSTRAINT fk_notification_channel_user FOREIGN KEY (user_id) REFERENCES `user`(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

`config` 是 JSON 文本。运行期解密后的常见字段（密钥落库前加密，见第 6 节）：

| platform | 主要 config 键 |
|---|---|
| wechat | `ilink_user_id`；绑定中 `qr_session`、`qr_url` |
| feishu webhook | `mode=webhook`，`webhook`，可选 `secret` |
| feishu app | `mode=app_oauth`，`appId`，`appSecret`，`accountDomain`；扫码中还有 `feishu_connect_*` |
| dingtalk | `mode=webhook`，`webhook`，可选 `secret` |
| qq | `appId`，`clientSecret`，`groupOpenId` 和/或 `userOpenId`；扫码中 `qq_connect_task_id`、`qq_connect_key` |
| telegram | `botToken`，`botUsername`，`chatId`，`chatTitle` |
| email | `recipients[]`，`smtpHost`，`smtpPort`，`useSSL`，`fromAddr`，`authCode` |

### 3.2 `notification_binding`

```747:759:services/invstbot/app/schema_mysql.py
CREATE TABLE IF NOT EXISTS notification_binding (
    id               BIGINT NOT NULL AUTO_INCREMENT,
    channel_id       BIGINT NOT NULL,
    platform         VARCHAR(32) NOT NULL,
    platform_user_id VARCHAR(191) NOT NULL,
    display_name     VARCHAR(191) NOT NULL DEFAULT '',
    created_at       {TS},
    PRIMARY KEY (id),
    UNIQUE KEY uq_notification_binding (channel_id, platform_user_id),
    KEY idx_notification_binding_channel (channel_id),
    CONSTRAINT fk_notification_binding_channel FOREIGN KEY (channel_id)
        REFERENCES notification_channel(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

### 3.3 `notification_outbox`

```761:789:services/invstbot/app/schema_mysql.py
CREATE TABLE IF NOT EXISTS notification_outbox (
    id            BIGINT NOT NULL AUTO_INCREMENT,
    user_id       BIGINT NOT NULL,
    channel_id    BIGINT NULL,
    binding_id    BIGINT NULL,
    kind          VARCHAR(64) NOT NULL,
    payload       TEXT NOT NULL,
    status        VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN (
                      'pending','sent','failed','expired','delivering','outcome_unknown'
                  )),
    attempt_count INT NOT NULL DEFAULT 0,
    next_attempt_at {TS_NULL},
    max_attempts  INT NOT NULL DEFAULT 3,
    backoff_seconds DOUBLE NOT NULL DEFAULT 3,
    idempotency_key VARCHAR(128) NOT NULL,
    automation_run_id BIGINT NULL,
    last_error    TEXT NULL,
    created_at    {TS},
    sent_at       {TS_NULL},
    PRIMARY KEY (id),
    UNIQUE KEY uq_notification_outbox_idempotency (idempotency_key),
    ...
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

状态枚举：`pending` → `delivering` → `sent` | `failed` | `expired` | `outcome_unknown`；可重试失败回到 `pending`。

幂等：

- 表级唯一键：`idempotency_key`。
- 计算：`sha256(f"{base_key}:{channel_id}:{binding_id or 0}")`（`notify.py` 2154–2160 行）。
- Bot IM 发送的 `base_key`：`mybot-send:{uid}:{rid}:im:{payload摘要}`。
- 例行任务：`mybot_schedule:{run_id}`。
- 未传入时 `send_notification` 使用随机 UUID，因此同一业务重复调用 **不会** 自动去重，除非调用方传入稳定键。`automation_runner._notify_run_result` 当前调用未传 `idempotency_key`。

`kind` 为自由字符串，代码中出现过：`test`、`mybot_im_message`、`mybot_email`、`mybot_schedule_success`、`run_{status}`、积分不足通知等。

### 3.4 遗留表 `message_channel`

```718:728:services/invstbot/app/schema_mysql.py
CREATE TABLE IF NOT EXISTS message_channel (
    id           BIGINT NOT NULL AUTO_INCREMENT,
    user_id      BIGINT NOT NULL,
    channel_type VARCHAR(32) NOT NULL CHECK (channel_type IN ('wechat', 'email', 'telegram')),
    config_json  TEXT NOT NULL,
    enabled      TINYINT(1) NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    created_at   {TS},
    PRIMARY KEY (id),
    UNIQUE KEY uq_message_channel_user_type (user_id, channel_type),
    ...
);
```

`channels.py` 写明：真实 CRUD 在 `notify`；本模块只保留 PUT，避免旧设置页 404。新产品不要实现这张表。

### 3.5 不要和 IM 渠道混用的表

`ext_channel_usage`、`ext_channel_identity`、`ext_install_claim`、`ext_claim_code`、`ext_claim_rate`：外部 skill 安装身份与认领。默认 `MYFUND_CHANNEL_IDENTITY=off`。

---

## 4. API 与管理操作

鉴权：除特别注明外，均需 `Authorization: Bearer <JWT>`（`auth.get_current_user`）。公开合同别名：`/api/v1/channels` → `/api/channels`（`api_versioning.py`）。

前端封装：`/agent/repos/ai-agent-platform/apps/mybot-web/src/features/automations/api/client.js` 的 `channelsApi`。

成功时渠道对象（列表接口直接返回 **数组**，不是 `{items:[]}`）：

```json
{
  "id": 1,
  "platform": "feishu",
  "channel_type": "feishu",
  "enabled": true,
  "is_default": false,
  "bindings": [{"id": 9, "platform_user_id": "...", "display_name": "..."}],
  "config_meta": { "mode": "webhook", "has_webhook": true, "has_secret": false }
}
```

`config_meta` 只暴露非密字段和「有没有密钥」，不回传 secret / token / webhook URL 全文（webhook 只给 `has_webhook`）。

### 4.1 路由一览

实现均在 `/agent/repos/ai-agent-platform/services/invstbot/app/notify.py`，除非另注。

| 方法 | 路径 | 鉴权 | 请求 | 成功响应要点 |
|---|---|---|---|---|
| GET | `/api/channels` | JWT | — | 渠道数组 |
| POST | `/api/channels` | JWT | `{platform, config?, enabled?}` | 201 + 渠道对象；同平台已存在 409 |
| PATCH | `/api/channels/{id}` | JWT | `{enabled?, config?, is_default?}` | 更新后的渠道；空 patch 400；非本人 404 |
| POST | `/api/channels/{id}/test` | JWT | `{}` | `send_notification` 结果 `{ok, sent[], reason?, error?}` |
| POST | `/api/channels/{id}/bind-start?surface=` | JWT | — | 微信：`{qr_url, session, qr_data_url?}`；飞书 oauth：`{authorize_url, redirect_uri, qr_data_url?}` |
| GET | `/api/channels/{id}/bind-status` | JWT | — | 微信 `wait/scaned/confirmed/expired`；飞书 `ready/bound` |
| GET | `/api/channels/feishu/callback?code&state` | **无 JWT**，HMAC `state` | — | `surface=mybot` 返回完成 HTML；否则 302 到 `{PUBLIC_BASE}/settings/notifications?...` |
| POST | `/api/channels/{id}/qq-connect/start` | JWT | — | `{task_id, qr_url, qr_data_url?}` |
| GET | `/api/channels/{id}/qq-connect/status` | JWT | — | `wait/confirmed/expired`；confirmed 含 `app_id`、`user_openid` |
| POST | `/api/channels/{id}/telegram-connect/start` | JWT | `{bot_token?}` | `{ok, bot_username, deeplink}` |
| GET | `/api/channels/{id}/telegram-connect/status` | JWT | — | `wait` 或 `{status:confirmed, chat_id, display_name}`；webhook 冲突返回 error |
| POST | `/api/channels/{id}/feishu-connect/start` | JWT | — | `{qr_url, user_code, interval, qr_data_url?}` |
| GET | `/api/channels/{id}/feishu-connect/status` | JWT | — | `wait/confirmed/expired/denied/error`；confirmed 含 `app_id`、`open_id` |
| POST | `/api/channels/{id}/unbind` | JWT | `{binding_id}` | `{ok, binding_id}` |
| PUT | `/api/channels/{type}` | JWT | `{enabled, config?}` | 旧表 UPSERT；`channels.py` |

没有 DELETE 渠道。PATCH 的 `config` 是整体覆盖，不是字段级合并。

创建校验失败 422。飞书/钉钉 webhook 会做公网 URL 检查。微信创建允许空 config。QQ / Telegram / 飞书允许先建空渠道再扫码回填。

### 4.2 绑定流（设置页实际顺序）

- **微信**：无渠道则 `POST {platform:wechat, config:{}}` → `bind-start` → 前端轮询 `bind-status` → confirmed 后写 binding 与 `ilink_user_id`，并尽量把 iLink 返回的 bot 凭据落到文件。
- **QQ**：可先扫码 `qq-connect/*`，或手填 AppID / Secret / 群 openid 后 PATCH。
- **飞书**：卡片上可走官方 device-code `feishu-connect/*`（扫码创建 PersonalAgent 应用并绑定 open_id）；也可打开表单选手动 webhook 或 app_oauth。app_oauth 保存后 `bind-start` 出授权二维码，用户授权后回调写 binding。
- **Telegram**：可先建渠道，填 Bot Token → `telegram-connect/start` 调 `getMe` → 用户打开 `t.me/{username}` 发消息 → 轮询 `telegram-connect/status`。
- **钉钉 / 邮件**：表单保存 webhook 或 SMTP。

### 4.3 错误与权限

- 未登录 401。
- 渠道不属于当前用户：404「通道不存在」（不区分 403，避免枚举）。
- 钉钉 `bind-start`：400「钉钉 webhook 无需绑定」。
- 飞书 webhook 模式 `bind-start`：400。
- 微信无全局 bot token：409。
- 测试时适配器缺失：501。

Bot 工具另有一层：必须在当前 bot 回合、`_surface=mybot_local`、bot 属于该用户且启用；发送类调用可能先走审批（`invstbot_approvals`）。模型参数不能指定别人的账号或任意 webhook。

---

## 5. 各渠道细节

代码里 **没有** 对各 IM 厂商速率上限做客户端配额器。下面「速率」只写本仓库实际做了的限制；厂商侧限额需移植方自行查阅官方文档，本文不编造数字。

媒体：全部适配器只发文本。没有上传图片/文件的实现。

### 5.1 微信（iLink）

- 基址：`MYFUND_ILINK_BASE_URL`，默认 `https://ilinkai.weixin.qq.com`。
- Token 解析顺序：`MYFUND_WECHAT_BOT_TOKEN` → `MYFUND_WECHAT_CREDENTIALS_PATH` → `{SERVICE_DIR}/data/wechat-credentials.json` → `~/.agim/wechat-credentials.json`。
- 扫码：`GET /ilink/bot/get_bot_qrcode?bot_type=3`；轮询 `GET /ilink/bot/get_qrcode_status`。
- 出站：`POST /ilink/bot/sendmessage`，头：`AuthorizationType: ilink_bot_token`、`Authorization: Bearer …`、随机 `X-WECHAT-UIN`。正文换行改成 `\r\n`。`client_id` 为 `myfund:{毫秒时间戳}`（品牌字符串仍是 myfund）。
- 必须带未过期 `context_token`。内存 TTL 30 分钟。`ret == -14` 视为会话过期，清 context，outbox 记 `expired`。
- 入站轮询：`MYFUND_WECHAT_POLL_ENABLED`；未设置时若 `MYFUND_SCHEDULER_ENABLED=0` 则关闭。间隔 5 秒，约 60 秒 ping 一次 `getconfig`。
- 验签：iLink 调用靠 bot token，没有单独的入站 webhook 签名。
- 回复约束：用户需在窗口内先给机器人发过消息，否则主动推送失败。前端有对应提示。
- 缺口：context 只在进程内存；重启后要等下一轮 getupdates。多副本会重复拉 updates。

### 5.2 飞书

两种模式，默认 `webhook`。

**Webhook 自定义机器人**

- POST 用户提供的 webhook，JSON：`msg_type=text`，`content.text=...`。
- 若配置了 `secret`：`timestamp` 为秒级 Unix 时间，`sign = Base64(HMAC-SHA256(key=timestamp+"\\n"+secret, msg=空))`。这是 **出站加签**，证明本服务持有机器人密钥。
- 成功：HTTP 成功且 body `code` 为 0 或缺失。

**自建应用 `app_oauth`**

- `POST https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal` 取 `app_access_token`，缓存约 2 小时，提前 60 秒刷新；401 则强制刷新再发一次。
- `POST https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id`，`msg_type=text`。
- 用户绑定：OAuth `https://open.feishu.cn/open-apis/authen/v1/authorize`，scope `contact:user.base:readonly`；回调换 token `.../authen/v2/oauth/token`，取 `open_id`。
- `state` = `{channel_id}[.mybot].{HMAC-SHA256}`，密钥来自 `APP_SECRET` / `MYFUND_APP_SECRET` / `JWT_SECRET`。无过期时间字段。
- 回调 URL：`{MYFUND_PUBLIC_BASE_URL}/api/channels/feishu/callback`。生产须公网 HTTPS。
- 另一条「扫码连接」：`https://accounts.feishu.cn/oauth/v1/app/registration` device-code，`archetype=PersonalAgent`；若租户是 Lark 则改询 `https://accounts.larksuite.com`。成功后写入 appId/appSecret、`mode=app_oauth`，并用返回的 `open_id` 绑定。

入站事件、Encrypt Key、Verification Token：**未实现**。

### 5.3 钉钉

- 仅 webhook。校验失败信息：`dingtalk 本批仅支持 mode=webhook`。
- 若有 `secret`：毫秒时间戳，`sign = urlencode(Base64(HMAC-SHA256(key=secret, msg=timestamp+"\\n"+secret)))`，拼到 URL 查询串。
- Body：`msgtype=text`，`text.content=...`。
- 成功：HTTP 成功且 `errcode` 为 0 或缺失。
- 无绑定、无入站、无企业内部应用消息 API。

### 5.4 QQ

- Token：`POST https://bots.qq.com/app/getAppAccessToken`，body `appId` + `clientSecret`。缓存约 2 小时。
- 出站主动消息：`POST https://api.sgroup.qq.com/v2/groups/{openid}/messages` 或 `/v2/users/{openid}/messages`，`msg_type=0`，`content=文本`。**不带** `msg_id`（与监听器的被动回复不同）。
- 头：`Authorization: QQBot {token}`，`X-Union-Appid`。
- 目标优先级：有 group openid（binding 或 config 或 `MYFUND_QQ_GROUP_OPENID`）则发群；否则 `userOpenId` / `MYFUND_QQ_USER_OPENID`。
- 凭据：渠道 config 优先，否则 `MYFUND_QQ_APP_ID` / `MYFUND_QQ_CLIENT_SECRET`。
- 扫码：`POST https://q.qq.com/lite/create_bind_task`，本地随机 32 字节 key；二维码 `https://q.qq.com/qqbot/openclaw/connect.html?task_id=...&source=myfund&_wv=2`（`source` 仍为 myfund）。轮询 `poll_bind_result`；status 0/1=wait，2=confirmed，3=expired。`bot_encrypt_secret` 用 AES-256-GCM 解密（blob = nonce12 + ciphertext + tag16）。
- 扫码成功写 `userOpenId`，**不**自动写 group binding。
- 监听（可选）：`GET /gateway/bot` 取 `wss://*.qq.com`；Identify intents `1<<25`；处理 `GROUP_AT_MESSAGE_CREATE`、`C2C_MESSAGE_CREATE`、`GROUP_ADD_ROBOT`。被动回复窗口代码常量 300 秒；同会话节流 10 秒；回复截断 200 字；内存去重。私聊仅当发送者 openid 等于渠道绑定用户时，才附上该用户最近一条已发送通知摘要。群聊拒绝账户类问题。LLM 超时 25 秒，无工具。

### 5.5 Telegram

- API 基址 `https://api.telegram.org`。
- Token：config `botToken`/`bot_token`，否则 `MYFUND_TELEGRAM_BOT_TOKEN`。
- Chat：config `chatId`，否则第一条 binding，否则 `MYFUND_TELEGRAM_CHAT_ID`。
- 发送：`sendMessage`，`parse_mode=HTML`，先做 `& < >` 转义，按 4096 分段。
- 连接：`getMe` 校验 token；`getUpdates` 取最新 message/edited_message/channel_post 的 chat。若 bot 已设 webhook，API 409，提示先删 webhook。
- 错误映射：401 token 无效；403 被拉黑或未开始会话；400 chat not found；409 webhook 冲突。
- 无 secret_token webhook 入站实现。

### 5.6 邮件（同页但非 IM）

- 用户 SMTP，`smtplib`，默认 SSL 465 否则 STARTTLS 587。
- 每个 recipient 一条 binding，可多封。
- SMTP 主机同样走公网校验。
- Bot 的 `send_email` **不用** 用户 SMTP，而用平台发件 `no-replay@invstbot.com`（Cloudflare 或 Resend）。移植时不要把这两条路径混成一条。

### 5.7 Webhook URL 安全（飞书 / 钉钉）

`webhook_target_error`：必须是 http(s)、禁止 URL 内嵌用户名口令、默认禁止内网/本机。发送时用 `net_guard.pinned_sync_transport()` 钉扎已解析的公网 IP，减轻 DNS rebinding。`MYFUND_NOTIFY_ALLOW_PRIVATE_TARGETS=1` 可放行内网（自建中继）。

---

## 6. 安全

### 6.1 密钥存放

`secret_store.CHANNEL_SECRET_KEYS`：

`authCode`, `appSecret`, `app_secret`, `botToken`, `bot_token`, `secret`, `clientSecret`, `client_secret`, `qr_session`, `qq_connect_key`, `feishu_connect_device_code`

- 口令环境变量：`MYFUND_KEY_ENC_KEY`（`config.KEY_ENC_KEY`）。
- 已配置：AES-256-GCM，密文前缀 `enc:v1:`；读时明文与密文都接受；启动可把存量明文改密文。
- 未配置：仅当 `MYFUND_ALLOW_DEV_SECRET=1` 允许启动，此时明文落库并打警告；否则拒绝启动。
- 口令变更后旧密文无法解密，需用户重新填写。
- `notify.py` 文件头仍写「密钥入库原文、后续升级应用层加密」，与当前 `encrypt_config_secrets` **不一致**，以 `secret_store.py` 为准。

API 回传走 `config_meta`，不回传上述密钥。列表测试断言其他账号看不到凭据（`tests/test_mybot_messaging.py`）。

微信全局 token 在环境变量或权限 `0o600` 的凭据文件，不进渠道 config。

### 6.2 签名与回调

| 机制 | 用途 | 重放 |
|---|---|---|
| 飞书 webhook HMAC | 出站加签 | 厂商侧校验时间窗；本服务不接收飞书事件 |
| 钉钉 webhook HMAC | 出站加签 | 同上 |
| 飞书 OAuth `state` HMAC | 回调定位 channel | `hmac.compare_digest`；**无 nonce、无过期** |
| QQ 扫码 AES-GCM | 解密回传的 bot secret | task_id + 本地 key 存在渠道 config |
| QQ 网关 | Bot token + TLS WebSocket | 监听器内存 `seen`；进程重启后不保留 |
| Telegram | Bot token 放在 URL path | 无 webhook |

没有实现：飞书/钉钉/Telegram 入站签名校验、时间窗拒绝、事件 id 落库去重。

### 6.3 权限

- 渠道 API：JWT 用户只能碰自己的行。
- 飞书回调：无 JWT，只信 HMAC state；用 channel_id 加载渠道（`_load_channel_by_id` 不校验当前浏览器用户）。state 泄露即可把授权结果写到该渠道。
- Bot 发送：运行上下文里的 user/bot/run，禁止参数伪造账号。
- 审批：发送工具可要求用户批准后才真正外发。

### 6.4 SSRF

用户可填的 webhook 与 SMTP 主机会被服务器代为连接，因此做出站目标校验和连接钉扎。测试见 `app/tests/test_notify_ssrf.py`、`tests/test_net_guard.py`。

### 6.5 环境变量名（只列名字与读取位置，不含值）

| 变量 | 读取位置 | 作用 |
|---|---|---|
| `MYFUND_KEY_ENC_KEY` | `config.py` → `secret_store.py` | 渠道密钥加密口令 |
| `MYFUND_ALLOW_DEV_SECRET` | `config.py` | 开发时允许无加密口令 |
| `MYFUND_PUBLIC_BASE_URL` / `APP_BASE_URL` | `config.py`、`notify.public_base_url` | OAuth 回调与完成页 |
| `APP_SECRET` / `MYFUND_APP_SECRET` / `JWT_SECRET` | `notify._app_secret`、`auth.py` | JWT 与飞书 state HMAC |
| `MYFUND_WECHAT_BOT_TOKEN` | `config.py`、`notify.resolve_wechat_bot_token` | 全局微信 bot |
| `MYFUND_WECHAT_CREDENTIALS_PATH` | `notify.py` | 凭据文件路径覆盖 |
| `MYFUND_ILINK_BASE_URL` | `config.py`、`notify.py` | iLink 基址 |
| `MYFUND_WECHAT_POLL_ENABLED` | `config.py`、`notify._wechat_poll_enabled` | 微信 updates 轮询 |
| `MYFUND_QQ_APP_ID` / `MYFUND_QQ_CLIENT_SECRET` / `MYFUND_QQ_GROUP_OPENID` | `config.py`、`notify._qq_*` | QQ 回退凭据 |
| `MYFUND_QQ_USER_OPENID` | `notify._qq_user_openid`（`os.getenv`） | QQ 单聊回退 |
| `MYFUND_QQ_LISTENER` | `main.py` | 是否启动 QQ 监听 |
| `MYFUND_TELEGRAM_BOT_TOKEN` / `MYFUND_TELEGRAM_CHAT_ID` | `notify._telegram_*` | Telegram 回退 |
| `MYFUND_NOTIFY_CHANNEL_PRIORITY` | `config.py` | 默认优先级，默认 `wechat,dingtalk,feishu,email,qq`（不含 telegram） |
| `MYFUND_NOTIFY_CROSS_CHANNEL_FALLBACK` | `config.py` | 跨渠道回退，默认关 |
| `MYFUND_NOTIFY_MAX_ATTEMPTS` / `MYFUND_NOTIFY_RETRY_BACKOFF_SEC` / `MYFUND_NOTIFY_RETRY_WORKER_INTERVAL_SEC` | `config.py` | 环境默认；运行时还可被自动化配置覆盖 |
| `MYFUND_NOTIFY_ALLOW_PRIVATE_TARGETS` | `notify.py` | 允许内网 webhook/SMTP |
| `MYFUND_QRCODE_NODE_PATH` | `notify.py` | 可选 Node qrcode 库路径 |
| `MYFUND_SCHEDULER_ENABLED` | `config.py` | 间接影响微信轮询默认值 |
| `MYFUND_CHANNEL_IDENTITY` | `channel_identity.py` | 与 IM 无关的安装身份开关 |

`.env.example` 消息通道段见 `/agent/repos/ai-agent-platform/services/invstbot/.env.example` 约 144–156 行。

---

## 7. 参考代码与可移植骨架

### 7.1 真实实现摘录

适配器协议（可移植）：

```185:189:services/invstbot/app/notify.py
@runtime_checkable
class ChannelAdapter(Protocol):
    def send(
        self, channel: Channel, binding: Optional[Binding], message: Message
    ) -> SendResult: ...
```

注册表（平台名单是 InvstBot 的；注册方式可移植）：

```1483:1492:services/invstbot/app/notify.py
class AdapterRegistry:
    def __init__(self) -> None:
        self._adapters: Dict[str, ChannelAdapter] = {
            "email": EmailAdapter(),
            "feishu": FeishuWebhookAdapter(),
            "dingtalk": DingtalkWebhookAdapter(),
            "wechat": WechatIlinkAdapter(),
            "qq": QqOfficialAdapter(),
            "telegram": TelegramAdapter(),
        }
```

出站认领，避免崩溃后重复发送（可移植）：

```1968:1977:services/invstbot/app/notify.py
def _claim_outbox_delivery(conn, outbox_id: int) -> bool:
    """Commit ``delivering`` before the adapter runs, so a crash cannot retry it."""
    cur = conn.execute(
        "UPDATE notification_outbox SET status = 'delivering' "
        "WHERE id = ? AND status = 'pending'",
        (int(outbox_id),),
    )
    claimed = int(getattr(cur, "rowcount", 0) or 0) > 0
    _commit_conn(conn)
    return claimed
```

钉钉出站加签与发送（可移植算法；URL 校验要保留）：

```721:745:services/invstbot/app/notify.py
class DingtalkWebhookAdapter:
    def send(
        self, channel: Channel, binding: Optional[Binding], message: Message
    ) -> SendResult:
        cfg = channel.config or {}
        webhook = _webhook_url(cfg)
        ...
        secret = str(cfg.get("secret") or "")
        url = webhook
        if secret:
            ts = str(int(time.time() * 1000))
            sign = dingtalk_webhook_sign(ts, secret)
            sep = "&" if "?" in url else "?"
            url = f"{url}{sep}timestamp={ts}&sign={sign}"
        payload: Dict[str, Any] = {
            "msgtype": "text",
            "text": {"content": message.text() or message.title},
        }
```

微信只把入站 updates 当成 context 刷新（InvstBot 现状，移植对话能力时不要照抄成「已接入 agent」）：

```1273:1280:services/invstbot/app/notify.py
    def ingest_updates(self, payload: Dict[str, Any]) -> None:
        for msg in payload.get("msgs") or []:
            if not isinstance(msg, dict):
                continue
            uid = str(msg.get("from_user_id") or "").strip()
            tok = str(msg.get("context_token") or "").strip()
            if uid and tok:
                self.set_context(uid, tok)
```

### 7.2 新产品可复制的最小骨架

下面是 **建议骨架**，不是仓库原文。标注了哪些是通用、哪些不要从 InvstBot 原样带走。

```python
# portable: adapter contract
class SendResult:
    def __init__(self, ok, error=None, detail=None):
        self.ok, self.error, self.detail = ok, error, detail or {}

class ChannelAdapter:
    platform: str
    def send(self, channel, binding, message) -> SendResult:
        raise NotImplementedError

# portable: CRUD + ownership
# POST /channels {platform, config}  -> encrypt secrets, unique (user_id, platform)
# GET  /channels                     -> config_meta only
# PATCH /channels/{id}               -> enabled / is_default / config
# POST /channels/{id}/test           -> outbox kind=test, ignore_enabled
# POST /channels/{id}/unbind         -> delete binding AND clear target fields in config

# portable: outbound webhook handler is NOT required for DingTalk/Feishu custom bots.
# Those platforms receive YOUR post; they do not call you.

def deliver(user_id, channel_id, payload, idempotency_base):
    key = sha256(f"{idempotency_base}:{channel_id}:{binding_id or 0}")
    row = insert_outbox_if_absent(key)          # unique idempotency_key
    if not claim_pending_to_delivering(row):    # commit before network
        return previous_status(row)
    result = registry[channel.platform].send(...)
    mark_sent_or_retry_or_fail(row, result)
    return result

# InvstBot-specific, do not copy blindly:
# - WeChat iLink global bot + 30 min context
# - QQ listener CHANNEL_ID=12 / OWNER_ID=15 and myfund prompts
# - Feishu OAuth redirect to /settings/notifications (mybot-web has no such route)
# - PUT /api/channels/{wechat|email|telegram} legacy table
# - client_id prefix "myfund:" and QQ connect source=myfund
# - env var prefix MYFUND_*
```

建议新产品的入站（若需要对话）单独做，本仓库没有可搬的完整实现：

```python
# NOT in InvstBot IM channels today
async def inbound_webhook(request):
    verify_platform_signature(request)     # timestamp window + nonce store
    event_id = extract_event_id(request)
    if already_processed(event_id):
        return ack()
    user = map_platform_identity_to_account(event)
    thread = map_to_conversation(user, event.chat_id)
    enqueue_agent_turn(thread, event.text)  # ack first, work async
    return ack()
```

---

## 8. 集成节奏

Git 历史能还原本产品的生长顺序（日期为提交日）。下面阶段划分 **依据这些提交**；若新产品没有 iLink/QQ 包袱，第 8.2 节给出更短的推荐顺序，并标明那是建议。

### 8.1 本仓库实际顺序

| 时间 | 提交 | 能力 |
|---|---|---|
| 2026-08-27 | `7782ab8a` 消息通知体系完整化 | 渠道 CRUD、适配器、通知主路径 |
| 2026-09-06 | `af983d51` 投递可重试且避免重复发送 | outbox 重试安全 |
| 2026-09-16 | `348e12c7` webhook/SMTP SSRF | 出站目标校验 |
| 2026-09-16 | `ea4b505d` 通道密钥加密 | `MYFUND_KEY_ENC_KEY` |
| 2026-09-16 | `db8eb9df` QQ 扫码；`f3da236d` 飞书 device-code；`b8626df5` Telegram | 扫码/Token 连接 |
| 2026-09-16 | `3f9ab1e1` 微信扫码保存 bot 凭据 | 掉线重扫自愈 |
| 2026-09-17 | `b40321e1` QQ 常驻监听 + LLM 回复 | 唯一接近「IM 里问答」的入站 |
| 2026-09-23 | `def05e49` 盯盘宝多渠道通知 | 外部 skill 侧通知（另一条产品线） |
| 2026-10-30 | `115bca09` bot 账号消息 | `list_delivery_channels` / `send_im_message` |
| 2026-11-13 | `00fde53e` 出站 IP 钉扎 | SSRF 加固 |
| 2026-11-17 | `38dfbcf7` InvstBot 拥有后端 | 代码迁到 `services/invstbot` |

### 8.2 建议移植顺序（新产品）

这是建议，不是本仓库的发布火车。原则：先做出站闭环，再做难绑定的 IM，最后才做入站对话。

**阶段 A — 骨架（无真实 IM）**  
做表、加密、CRUD、所有权、启用开关、默认渠道、outbox、测试发送的假适配器。  
验收：用户 A 不能读用户 B；密钥不回传；重复幂等键不双发；进程在 delivering 中被杀后状态为 `outcome_unknown`。  
回滚：关掉通知开关，保留表。

**阶段 B — 钉钉 webhook，然后飞书 webhook**  
最少凭据、无长连接。必须带 SSRF 校验。  
验收：错误 secret 时厂商拒绝；内网 URL 保存失败；测试消息到达指定群。  
回滚：停用该平台适配器，渠道行可留。

**阶段 C — Telegram**  
用户自备 Bot Token；`getUpdates` 识别 chat。文档写明不能与该 bot 的 webhook 并用。  
验收：错误 token 失败；用户对 bot 发消息后能测通；4096 分段。  
回滚：停用 telegram 适配器。

**阶段 D — 飞书应用消息**  
先手动 appId/secret + OAuth，再考虑 device-code 扫码。回调必须公网 HTTPS；`state` 建议加过期与一次性 nonce（本仓库没有，属改进）。  
验收：绑定 open_id 后应用消息到达个人；webhook 模式不走绑定。  
回滚：切回 webhook 模式。

**阶段 E — QQ 官方机器人出站**  
先出站，监听器默认关闭。不要复制写死的 channel/user id。  
验收：扫码或手填后群/单聊能收到主动文本。  
回滚：关 QQ 渠道。

**阶段 F — 微信 iLink**  
依赖全局 bot、扫码、30 分钟窗口、常驻轮询。单 worker。  
验收：绑定后用户先发一条消息，测试推送成功；窗口过后失败且状态 `expired`；重发用户消息后恢复。  
回滚：关轮询与微信渠道。

**阶段 G — 可选：IM 入站驱动 agent**  
本仓库只有 QQ 的受限问答。若要做，单独立项：验签、ack、身份映射、会话、审批、与出站窗口的关系。  
验收：伪造签名拒绝；重复事件不双开 turn；未绑定用户不能进别人的账号。  
回滚：关入站消费者，保留出站。

邮件可与阶段 B 并行，但不要和「IM 渠道」验收绑死。Bot 主动 `send_im_message` 放在至少两家 IM 出站稳定之后。

---

## 9. 运维注意

### 9.1 重试与重复投递

- 默认可重试 3 次。自动化配置默认 `backoff_seconds=30`、`retry_poll_interval_sec=15`；`config.py` 环境默认 backoff 为 3 秒。以运行中的自动化配置为准（`notify._notification_delivery_policy`）。
- 微信 `expired` 不重试。
- `delivering` 中断 → `outcome_unknown`，需人工判断是否补发。Bot 工具明确告诉模型不要重发。
- 调用方不传稳定 `idempotency_key` 时，重复业务调用会再发一次。
- 跨渠道回退默认关闭，避免发到用户没选的平台。
- 单次 `send_notification` 最多 20 条 delivery（`MAX_DELIVERIES`）。

### 9.2 可观测性

代码里主要是 logger：适配器异常、outbox 中断、QQ 事件（目标做了短 hash）、微信 poll 失败。没有独立的通知 metrics 模块。建议移植时至少打：`outbox_id`、platform、status、attempt、是否 idempotent；禁止打 token、webhook 全文、消息正文里的密钥。

组件状态：`main.py` 把 `notification_retries`、`wechat`、`qq_listener` 标为 ready/disabled/degraded。

### 9.3 已知缺口与未完成

1. **没有** IM 入站 → InvstBot agent turn 的主路径。微信轮询只为出站窗口服务。
2. QQ 监听写死渠道 12 / 用户 15，提示词仍是 myfund；默认关闭。
3. 无删除渠道 API/按钮；解绑不清 config 目标字段。
4. Telegram 连接不写 `notification_binding`；工作流契约不含 telegram；默认优先级不含 telegram。
5. 飞书非 mybot 回调跳到 `/settings/notifications`，`mybot-web` 没有这条路由。InvstBot 前端传 `surface=mybot`，走完成 HTML。
6. 飞书 OAuth `state` 无过期。
7. 微信 `context_token` 只在内存。
8. 出站全是文本；无媒体。
9. `notify.py` 模块注释仍称密钥明文落库，与 `secret_store` 不符。
10. 多处品牌残留：`myfund:` client_id、QQ `source=myfund`、文档 `backend-overview.md` 未列 Telegram/QQ/飞书 connect 新路由。
11. `automation_runner` 结果通知未传幂等键。
12. 旧 `PUT /api/channels/{type}` 仍挂载。
13. 厂商速率限制未在客户端实施。
14. 管理后台不能查看或重置用户渠道。
15. `https://invstbot.ai` 本次无法打开，未能对照线上 UI。

### 9.4 回滚总原则

先关 `enabled` 与后台轮询/监听，再停适配器。不要在投递结果未知时自动补发。加密口令不能随意轮换，否则渠道密钥全部失效。

---

## 10. 移植必读文件索引

路径均相对于 `/agent/repos/ai-agent-platform`。

### 后端核心

- `services/invstbot/app/notify.py` — 适配器、CRUD、绑定、outbox、决策链
- `services/invstbot/app/channels.py` — 旧 PUT 占位
- `services/invstbot/app/secret_store.py` — 渠道密钥加解密
- `services/invstbot/app/schema_mysql.py` — `notification_*`、`message_channel`、ext_channel_* 
- `services/invstbot/app/schema_sqlite.py` — 同上 SQLite
- `services/invstbot/app/main.py` — 路由挂载、微信/QQ/重试生命周期
- `services/invstbot/app/config.py` — 通知与 IM 相关环境变量
- `services/invstbot/app/auth.py` — JWT `get_current_user`
- `services/invstbot/app/api_versioning.py` — `/api/v1/channels` 别名
- `services/invstbot/app/net_guard.py` — webhook 出站钉扎
- `services/invstbot/app/qq_listener.py` — 可选 QQ 入站
- `services/invstbot/app/mybot_messaging.py` — bot 侧 IM 发送工具
- `services/invstbot/app/mybot_wake.py` — 例行任务出站
- `services/invstbot/app/automation_runner.py` — 自动化结果通知
- `services/invstbot/app/automation_config.py` — 投递策略默认值
- `services/invstbot/app/workflow/nodes/notify.py` — 工作流通知节点
- `services/invstbot/app/workflow_notifications.py` — 通知页脚等
- `services/invstbot/app/mybot_workflow_notify.py` — `mybot` 渠道（非 IM）
- `services/invstbot/app/db.py` / `db_engine.py` — 连接与 IntegrityError 映射
- `services/invstbot/.env.example` — 变量名示例（无真实密钥）

### 前端

- `apps/mybot-web/src/components/BotRail.jsx`
- `apps/mybot-web/src/features/automations/components/ChannelsDialog.jsx`
- `apps/mybot-web/src/features/automations/components/ChannelSettings.jsx`
- `apps/mybot-web/src/features/automations/components/NotifyChannelSelect.jsx`
- `apps/mybot-web/src/features/automations/components/AutomationEditorDialog.jsx`
- `apps/mybot-web/src/features/automations/api/client.js`
- `apps/mybot-web/src/features/automations/lib/channelUtils.js`
- `apps/mybot-web/src/features/automations/lib/copy.js`
- `apps/mybot-web/src/lib/i18n.js`
- `apps/mybot-web/src/features/admin/RuntimePanel.jsx` — 仅全局投递策略

### 契约与文档

- `services/invstbot/contracts/workflow-node-contract.json`
- `apps/mybot-web/src/features/automations/lib/workflowContract.js`
- `services/invstbot/docs/adr/0006-workflow-notify-mybot-channel.md`
- `services/invstbot/docs/backend-overview.md` — 部分过时，需对照代码
- `services/invstbot/README.md`

### 测试

- `services/invstbot/app/tests/test_notify.py`
- `services/invstbot/app/tests/test_notify_ssrf.py`
- `services/invstbot/app/tests/test_qq_listener.py`
- `services/invstbot/tests/test_telegram.py`
- `services/invstbot/tests/test_mybot_messaging.py`
- `services/invstbot/tests/test_net_guard.py`
- `apps/mybot-web/src/lib/automationEditor.test.js`
- `apps/mybot-web/src/lib/manageRoutes.test.js`

### 相关但不要当成 IM 渠道来搬

- `services/invstbot/app/channel_identity.py`
- `services/invstbot/app/channel_claim.py`
- `services/invstbot/app/channel_claim_api.py`
- `services/invstbot/app/channel_task_visibility.py`
- `services/invstbot/migrations/20260923_ext_channel_usage.sql`
- `services/invstbot/migrations/20260926_channel_claim.sql`
- `services/invstbot/app/routine_webhooks.py`
- `services/invstbot/app/connector_routes.py` — 钉钉连接器，不是通知渠道
- `apps/myfund-web/src/components/NotifyChannelSelect.jsx` — myfund 前端

---

## 附录：给移植评审的一句话结论

InvstBot 的「管理 IM 通知渠道」是 **登录用户自己的出站通知配置**：六种平台、每平台一条、加密存凭据、outbox 投递、bot 可按用户指令外发。它还不是「在 IM 里和 agent 对话」的双向通道。移植时先复制出站与绑定，把入站对话单独立项。

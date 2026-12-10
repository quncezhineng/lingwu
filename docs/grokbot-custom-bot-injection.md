---
cursor:
  subagentId: "bc-b4b6da5c-d1c4-5b31-a82a-f3df2a866fd5"
---

# Grok Bot 自定义 bot 的上下文注入机制调研（对照灵悟常驻技能）

> 只用公开资料。所有链接打开日期均为 **2026-12-10（北京时间）**。
> 可信度标记：**【官方文档】** docs.x.ai / docs.grok.com；**【官方更新日志】** x.ai/changelog/bot；**【官方人员】** forum.cursor.com 上 `SpaceXSITeam` 组成员的回复；**【第三方】** 用户实测或外部文章；**【不确定】** 查不到或只是推测。
> 对照对象：[常驻技能详细设计](/cursor/stores/bc-6a9ed0f5-8ab5-4b44-960f-a2a43eaf4932/docs/pinned-skills-design.md)（只读）。

## 0. 结论

1. **是，Grok Bot 也做上下文注入，而且大体也是「每轮常驻一小份 + 其余按需取」**。每轮都带的有：bot 的描述、团队规则、技能清单（名称加描述）、最新一部分记忆、已连接应用列表；技能正文和较老的记忆要靠工具按需读取 [D-hooks][F-mem60][F-mem68][F-tricks]。
2. **技能格式就是 `SKILL.md` 文件夹**，存在 bot 的云电脑上，由 `Skill` 工具按需加载、`UpdateSkill` 工具保存，模型根据描述自己决定用哪个 [F-30min][F-slack]。官方文档**没有提供「固定 / 强制加载」开关**：要么在请求或 routine 里点名，要么复制正文贴进对话。
3. **不可改的规则层有，但不在技能里**：团队管理员设的 Team Rules / Group Rules，成员关不掉；Auto-review 的团队规则锁定不可编辑，冲突时「Ask first」优先 [D-ent][D-settings]。官方人员明确说，bot 描述「每轮都读，但只当自我描述，不当必须遵守的规则」，要强制执行就用审批规则 [F-mem68]。
4. **token 预算只公开了零星数字**：每条记忆最多 500 字符；记忆按「最新优先、有大小上限」进提示词；长对话接近上限时自动摘要。总预算和每段配额都没公开 [F-mem60][F-mem68][F-ctx]。
5. **分享模板**会带上身份、描述、技能、routine（文档原文），实测还会带指令和记忆笔记；但不带电脑、登录和对话历史。技能能不能导进对方账号，长期有 bug [D-bots][F-tpl]。
6. **对灵悟最值得借鉴的**：在「平台锁定」之外再加一层「组织规则」；把常驻正文写成「路由 + 叶子文件」的结构来省 token；把记忆注入做成「最新优先、有上限、超出的走检索」；分享时列出实际带了哪些内容（第 4 节）。

---

## 1. 人设与指令（instructions）

| # | 结论 | 可信度 | 出处 |
|---|---|---|---|
| 1.1 | 创建个人 bot 只填名字和头像。职责、数据来源、审批边界要在**第一条消息**里交代，并让它「记住」。 | 官方文档 | [D-bots] |
| 1.2 | **个人 bot 已经没有描述，也没有「Bot settings」页**，想改它做什么就在聊天里说。Team Bot 仍有描述，由 owner 或 Manager 在 About 里编辑。 | 官方文档 | [D-bots]、[D-settings]「Per-bot settings」 |
| 1.3 | 长期规则（例如「以后发外部消息都先问我」）由 bot **写进记忆**，不写进单独的指令字段。 | 官方文档 | [D-bots]「Edit a Bot」 |
| 1.4 | 描述「每轮都读，但只当自我描述，不当必须遵守的规则」。要强制执行，请用审批和 Auto-review 规则。 | 官方人员 | [F-mem68] |
| 1.5 | 桌面端详情页改版后，个人 bot 的 Instructions 字段没有了。官方人员表示目前「没有一个每轮必然生效、又能查看的 per-bot 指令字段」，并建议：硬边界用 Auto-review，流程用私有技能。 | 官方人员 | [F-instr] |
| 1.6 | Team Bot 区分「共享描述」和「私有指令」：新 Team Bot 的第一条私信展示共享描述，而不是私有指令。 | 官方更新日志（1.3.0，11-24） | [C-log] |
| 1.7 | 指令注入在哪：官方只说「规则、共享记忆、可用的已连接应用等上下文，通常放在 `attachment` 块的 `text` 里」，另有系统提示词，但系统提示词和工具定义不会发给钩子。描述或指令具体放在系统提示词还是 attachment 里，没有公开。 | 官方文档；具体位置**不确定** | [D-hooks]「Blocks」「Coverage」 |
| 1.8 | 只有用户本人的消息算指令；网页、邮件里的指示不算授权，外部内容会被标成不可信数据（untrusted data）。 | 官方文档 | [D-how]、[D-sec] |

## 2. 技能（skills）

| # | 结论 | 可信度 | 出处 |
|---|---|---|---|
| 2.1 | 技能是「一套可复用的做事说明」，建议写明：何时使用、输入和权限、步骤、如何验证、返回什么、哪些操作要审批。 | 官方文档 | [D-skills] |
| 2.2 | **格式是 `SKILL.md`**：bot 电脑上有技能文件夹，加载失败时报「SKILL.md is missing」。Slack 频道环境下的路径是 `/home/box/agent-data/workflows/<skill>/SKILL.md`。 | 官方人员确认机制；路径来自第三方 | [F-30min]、[F-slack] |
| 2.3 | 技能库存在服务端，保存后再**复制到 bot 电脑**。电脑休眠时这一步可能被跳过，所以会出现「清单里有、正文读不到」的情况。 | 官方人员 | [F-30min] |
| 2.4 | 工具名：保存用 `UpdateSkill`，加载用 `Skill`，有 `scope: "user"`（全账号共享）和 `scope: "bot"`（只属于这个 bot）两种作用域。 | 第三方实测，官方人员回复中未否认 | [F-30min]、[F-slack] |
| 2.5 | 私有技能是「所有 bot 共用的一个库」，也可以按 bot 启用。团队成员可以把技能存成某个 bot 专用，分享这个 bot 时技能随之带走。 | 官方文档 | [D-skills] |
| 2.6 | **常驻还是按需**：技能描述每个任务都会加载，正文按需加载。有用户实测：把 4 个重叠技能合并成 1 个路由技能后，常驻的描述字数从 131 降到 39。 | 第三方实测 | [F-tricks] |
| 2.7 | 「技能加载器」是一个独立工具调用（Inference hooks 文档里列为不发帧的调用），开发者模式的日志里能看到「skill loads」。 | 官方文档 | [D-hooks]、[D-mcp] |
| 2.8 | **模型怎么决定调用**：根据描述。官方原话是「队友和他们的 bot 用描述判断何时适用」，所以发布技能前必须有描述。用户也可以点名使用（`/` 或直接说技能名）。 | 官方文档 | [D-skills] |
| 2.9 | 加载后完整遵循：更新日志写「bot 会完整遵循已加载的技能，包括长技能的中间部分」。 | 官方更新日志（1.3.0） | [C-log] |
| 2.10 | **能不能带脚本或 references 子目录**：技能是文件夹，发布到团队时会拒绝文件夹里的链接和不可读文件，说明文件夹里可以有其他文件。有用户反馈「技能编辑器会忽略辅助文件，只能用 shell 拷进去」；按需加载辅助文件的分支式技能，是用户向官方提的需求。Grok Bot 文档本身没有写 `scripts/`、`references/` 的约定。 | 官方更新日志加第三方；对 `scripts/` 的官方支持**不确定** | [C-log]（1.2.0，11-16）、[F-tricks] |
| 2.11 | 插件 = MCP 服务器 + 技能。应用目录与 Cursor Marketplace 共用（Notion 插件页写着「Published by Notion on the Cursor Marketplace」）。在 Grok Build 的插件规范里，技能就是 `skills/<name>/SKILL.md`，可以带 `scripts/`、`references/`、`assets/`，资源「按需渐进加载」。推测 Grok Bot 的插件技能沿用同一格式。 | Grok Build 部分为官方文档；**套用到 Grok Bot 是推测** | [D-how]、[X-notion]、[B-skills]、[B-plugref] |
| 2.12 | 插件装好后，它的技能马上可用。 | 官方更新日志（10-24，经第三方转引） | [T-laurel] |
| 2.13 | **有没有「固定 / 强制加载」**：Grok Bot 文档和更新日志里都**没有**。最接近的做法有三种：routine 的 Instruction 里点名技能；在请求里点名；在 Slack 频道里直接贴技能正文（官方给的变通方法）。Grok Build 有 `disable-model-invocation: true`（只能手动调用），也能把技能当 Custom Mode 在整个会话常驻；第三方看到 pstack 插件的技能在 Grok Bot 里也带这个字段，结果是它不出现在技能清单里。但 Grok Bot 没有对应 Custom Mode 的常驻机制。 | Grok Bot 部分：**未见，结论不确定**；Grok Build 部分为官方文档 | [D-skills]、[F-slack]、[B-skills]、[F-tpl] #20 |
| 2.14 | 不同运行环境下技能可见性不同：Slack 频道线程跑在另一台共享电脑上，私有技能库不在那里（官方说这是有意的）。 | 官方人员 | [F-slack] |

## 3. 记忆、知识文件、连接与工具

| # | 结论 | 可信度 | 出处 |
|---|---|---|---|
| 3.1 | 每个 bot 有自己的记忆：偏好、要求遵守的规则、关于你的事实、带日期的工作日志。姓名、时区等少量事实所有 bot 共享。 | 官方文档 | [D-bots]、[D-how] |
| 3.2 | **注入方式**：提示词里只放一部分记忆，即最新的 profile 条目、最近的日志条目，再加一小部分共享事实。更老的只能靠记忆搜索取到，每次搜索返回的条数有限。「不是随机选，是大小上限加最新优先」。 | 官方人员 | [F-mem60] |
| 3.3 | 对话开始时 bot 看到的记忆是一份快照，**新开对话或摘要后才刷新**；对话中途存的记忆要靠搜索才能马上找到。每条最多 500 字符，超出截断。每次对话后后台会自动补存或删除，不出现在 bot 的动作记录里。 | 官方人员 | [F-mem68] |
| 3.4 | 记忆存储已从「bot 电脑上的 `memory/profile.md`、`memory/log/YYYY-MM.md`」迁到服务端。 | 官方人员（11-01 更正此前说法） | [F-mem68] |
| 3.5 | 第三方说记忆召回有约 4,000 字符的预算，并按 `episode` 等档位排序。 | 第三方，**不确定** | [X-cmem] |
| 3.6 | 记忆按类别分开存：人和组织、你的 profile、长期指令（standing instructions）、项目。 | 官方更新日志（1.2.3，11-18） | [C-log] |
| 3.7 | Team Bot 的记忆：协作者教的内容先成为待审建议，由 owner 或 Manager 在 Knowledge 里批准；团队记忆和技能对所有人生效。 | 官方文档 | [D-team]、[D-teamcreate] |
| 3.8 | **知识文件**：个人 bot 没有「知识库上传」入口。文件放在共享电脑的 `/workspace` 或 Library 里，靠工具读取。Team Bot 的详情里有 Files 页。文件是否自动注入提示词，没有公开，推测不会，要靠工具读。 | 官方文档；注入方式**不确定** | [D-files]、[D-teamcreate] |
| 3.9 | **连接 / 工具**：应用（插件 / MCP）在账号范围内对所有 bot 可用，可以逐个开关工具。MCP 的 `prompts/*` **不开放**，官方建议「把可复用指令打包成插件技能」。OAuth 令牌留在后端，不进电脑。「可用的已连接应用」作为上下文放进 attachment 块。 | 官方文档 | [D-mcp]、[D-apps]、[D-hooks] |
| 3.10 | 对话记录每轮全量发送，接近上限时自动摘要，没有手动压缩。 | 官方人员 | [F-ctx]（经 [T-laurel] 转引），[D-hooks] |

## 4. 平台规则层、优先级、冲突与 token 预算

| # | 结论 | 可信度 | 出处 |
|---|---|---|---|
| 4.1 | **Team Rules**：管理员在后台添加，作用于 Grok Build、Grok Bot 或两者；应用到 Grok Bot 的规则「始终必选，成员不能关」，官方建议写得「短而少」。另有按人群分组的 Group Rules，和 Team Rules 合并生效。规则改动后，已有 bot 立即遵循。 | 官方文档；更新日志（1.1.0） | [D-ent]、[C-log] |
| 4.2 | **Auto-review**：这是动作审批层，由独立的审查模型做，不是提示词。团队规则锁定，界面显示「Required by your admin」；个人规则只能更严，冲突时「Ask first」优先。 | 官方文档 | [D-settings]、[D-ent]、[T-laurel] |
| 4.3 | 官方的分工：「规则引导 bot，审批行为交给 Auto-review」，安全边界不要只靠记忆。 | 官方文档 | [D-ent]、[D-bots] |
| 4.4 | 平台自带的系统提示词存在，但内容不公开，也不发给推理钩子。 | 官方文档 | [D-hooks] |
| 4.5 | **技能、记忆、描述、团队规则之间的优先级**：没有公开的顺序表。只能确定三点：团队规则成员关不掉；描述不当规则；审批里「Ask first」优先。 | **不确定** | — |
| 4.6 | **token 预算**：公开的只有三处：每条记忆 500 字符、记忆按大小上限注入、对话接近窗口上限时摘要。总预算、技能清单预算、单个技能的上限都没公开；周用量按步骤和 token 计费。 | 官方人员加官方文档；其余**不确定** | [F-mem60]、[F-mem68]、[D-faq] |

## 5. 分享给别人的 bot 带什么

| # | 结论 | 可信度 | 出处 |
|---|---|---|---|
| 5.1 | **模板**（Share → Create a copy → Publish）：公开链接会暴露 bot 的「身份、描述、技能和 routine」；导入后是对方账号里的一份副本，**不带电脑、登录、对话历史**。官方提醒先删掉 API key 和内部 URL。 | 官方文档 | [D-bots]、[D-approvals] |
| 5.2 | 实测导入时会带上指令（instructions）、记忆笔记、routine（默认暂停）和插件引用；模板页上有「What it already knows」（即 notes）、「Playbooks it can run」（技能）、「Apps」几栏。卡号等敏感信息会从「作为模板分享的 bot」的记忆里清除。 | 第三方实测、公开模板页、官方更新日志（1.2.0） | [F-tpl]、[X-tinka]、[C-log] |
| 5.3 | 技能导入长期有 bug：预览里有技能，导入后是 `"skills": []`。官方人员确认在跟进；截至 10-21 仍有人复现。 | 官方人员加第三方 | [F-tpl] |
| 5.4 | 「复制」（Duplicate）会带 profile、设置、已启用技能、routine，**不带学到的记忆**（该功能 9 月一度下线）。 | 官方文档加官方人员 | [D-bots]、[F-mem60] |
| 5.5 | **Team Bot** 是另一种分享：大家用同一个 bot，共用一套应用、密钥、技能、文件；各人的聊天互相看不到。 | 官方文档 | [D-team] |
| 5.6 | 模板里的规则能否被导入方修改：导入的是副本，推测可以随意改。官方没有描述「锁定的模板技能」，只说「随应用或模板带来的技能不能再发布」。 | **不确定** | [D-skills] |

---

## 6. 与灵悟常驻技能设计的异同

| 维度 | Grok Bot（公开资料） | 灵悟（[pinned-skills-design.md](/cursor/stores/bc-6a9ed0f5-8ab5-4b44-960f-a2a43eaf4932/docs/pinned-skills-design.md)） | 异 / 同 |
|---|---|---|---|
| 人设与指令 | 个人 bot 没有指令字段，长期规则写进记忆；Team Bot 有描述和私有指令；描述每轮都读但「不当规则」 | Agent 的 persona 和 instructions 改由服务端构建器每轮注入，排在 T5 层 | 异：灵悟把指令当成有约束力的层，Grok Bot 弱化了指令字段 |
| 技能格式 | `SKILL.md` 文件夹，存在服务端库，再同步到 bot 电脑 | `SKILL.md` 或技能库条目；P3 计划做文件清单、`read_skill_file`、技能包 | 同：都是 SKILL.md；Grok Bot 已能放辅助文件，但编辑器不支持 |
| 默认加载 | 描述常驻，正文由 `Skill` 工具按需加载 | 清单常驻（≤180 字），正文由 `use_skill` 按需加载 | 同 |
| 固定 / 强制加载 | **无**；只能点名、在 routine 里点名，或贴正文 | `pinned` 开关，由服务端每轮注入，放在提示词尾部 | 异：这是灵悟的增量能力 |
| 平台锁定 | 技能层面没有；「随应用带来的技能」只是不能再发布 | `locked`：用户可见，但不能卸载、不能取消常驻、不能改 | 异 |
| 组织级规则 | Team Rules 和 Group Rules 必选、成员关不掉；Auto-review 团队规则锁定 | T0 平台安全规则写死在代码里；没有「组织管理员」这一层 | 异：Grok Bot 多一层可配置的组织规则 |
| 冲突优先级 | 未公开；只知道审批里「Ask first」优先、外部内容不可信、只有用户本人的消息算指令 | T0 到 T8 九层明确排序 | 异：灵悟更明确 |
| 记忆注入 | 最新优先、有大小上限的快照，超出靠搜索；每条 ≤500 字符；新对话或摘要后刷新 | 频道和后台任务改为 Top-K 8 条；单聊不注入，改用 `recall_memory` | 大体同（有上限加检索）；Grok Bot 用时间顺序，灵悟用 Top-K |
| 连接 / 工具 | 账号级插件，逐个工具开关；应用列表作为上下文注入；不支持 MCP prompts，改用技能 | 「连接」段由构建器注入 | 同 |
| token 预算 | 基本未公开；接近上限才摘要 | 常驻段 6k、单份 3k、总 24k，并有降级梯度 | 异：灵悟公开且可配置 |
| 分享 | 模板带身份、描述、技能、routine，实测还带指令和记忆笔记；技能导入有 bug；Team Bot 共用同一实例 | P1 的市场快照**不带**常驻配置，导入方只得到「已安装、不常驻」 | 异 |
| 可观测 | 开发者模式能看到技能加载日志；企业版审计记录「读了哪些技能」 | F12 分段报告（段名、token、是否降级、常驻 id） | 同方向 |

## 7. 对灵悟的可借鉴点

1. **在平台锁定之外补一层「组织规则」**（对应 Team Rules / Group Rules）。灵悟目前的 T0 写死在代码里。若以后面向机构或投顾团队，可以在 T0 和 T1 之间加一层管理员可配、成员关不掉的短规则，并沿用 Grok Bot 的约束：短、少、只做引导，硬性审批交给工具审批层。（属于新功能，建议放进 P4 讨论。）
2. **明确告诉用户「人设不等于约束」**。Grok Bot 官方直说描述只是自我描述，要强制就用审批。灵悟把 instructions 排在 T5、常驻技能排在 T1 到 T3，方向一致。可以在技能页文案里点明：「想一定执行，就设为常驻；人设只影响风格。」
3. **常驻正文采用「路由 + 叶子」结构**。用户实测这样能少加载 18% 到 49% 的字数。灵悟的 `pinned_summary_zh` 和要点模式可以再进一步：常驻只放路由规则，细节放 `references/` 由 `read_skill_file` 按需读取（对应设计第 18 节 P3）。也可以加一个技能 lint，报告「常驻字数」并标出重复或冲突的规则（这正是用户向 Grok Bot 提的需求）。
4. **记忆注入用「最新优先 + 上限 + 检索兜底」，并限制单条长度**。Grok Bot 每条 500 字符、快照在新对话或摘要后才刷新，这两点可以直接参考，用来定灵悟记忆 Top-K 的单条上限和刷新时机，同时要防止对话中途写入的记忆和快照不一致。
5. **分享时给出「带了什么 / 没带什么」清单**。Grok Bot 的技能导入长期静默丢失，招致大量用户抱怨。灵悟市场导入时应显式列出：哪些技能已复制、常驻配置不随模板带走（P1 的既定决策）、哪些项没导入，并加回归测试。
6. **不同运行环境的可见性要保持一致**。Grok Bot 在 Slack 频道里「清单里有、正文读不到」。灵悟的构建器已统一各条路径，验收时应覆盖「清单展示了的技能，`use_skill` 一定能读到」，尤其是频道 work 模式和后台任务。
7. **不建议照搬的地方**：Grok Bot 把长期规则交给模型自动写进记忆（不经确认，后台还会自动增删）。这种做法可控性差，论坛上有大量投诉。灵悟的常驻和锁定由服务端确定性注入，更适合投研合规场景，应保持。

---

## 8. 出处（打开日期均为 2026-12-10）

| 代号 | 链接 | 类型 |
|---|---|---|
| D-bots | https://docs.x.ai/grok-bot/bots（markdown：https://docs.grok.com/grok-bot/bots.md） | 官方文档 |
| D-skills | https://docs.x.ai/grok-bot/skills-routines-and-automations | 官方文档 |
| D-how | https://docs.x.ai/grok-bot/how-grok-bot-works | 官方文档 |
| D-hooks | https://docs.x.ai/grok-bot/inference-hooks（「Blocks」「Coverage」两节） | 官方文档 |
| D-mcp | https://docs.x.ai/grok-bot/mcp | 官方文档 |
| D-apps | https://docs.x.ai/grok-bot/computer-and-apps#connect-an-app | 官方文档 |
| D-settings | https://docs.x.ai/grok-bot/settings-and-notifications | 官方文档 |
| D-ent | https://docs.x.ai/grok-bot/teams-and-enterprises（「Team rules」「Auto-review rules」「Group settings」「Public template sharing」） | 官方文档 |
| D-team | https://docs.x.ai/grok-bot/team-bots | 官方文档 |
| D-teamcreate | https://docs.x.ai/grok-bot/create-a-team-bot | 官方文档 |
| D-approvals | https://docs.x.ai/grok-bot/approvals-security-and-privacy | 官方文档 |
| D-sec | https://docs.x.ai/grok-bot/security | 官方文档 |
| D-files | https://docs.x.ai/grok-bot/files-and-results | 官方文档 |
| D-faq | https://docs.x.ai/grok-bot/faq | 官方文档 |
| C-log | https://x.ai/changelog/bot（1.0.3 至 1.10.0，2026-11-12 至 12-09） | 官方更新日志 |
| F-mem60 | https://forum.cursor.com/t/grok-bot-prune-compact-an-agent-s-context-without-creating-a-new-bot/168333/60（deanrie，SpaceXSITeam，2026-10-26） | 官方人员 |
| F-mem68 | 同一帖 #68（deanrie，2026-11-01） | 官方人员 |
| F-instr | https://forum.cursor.com/t/grok-bot-macos-unable-to-see-or-edit-bot-instructions-or-skills-on-desktop/173803（kevinn，SpaceXSITeam，2026-10-05、10-09） | 官方人员 |
| F-30min | https://forum.cursor.com/t/grok-bot-new-skill-saved-with-updateskill-shows-in-the-catalog-but-takes-30-min-to-reach-the-bot-computer/178607（Colin，SpaceXSITeam，2026-11-17） | 官方人员加用户 |
| F-slack | https://forum.cursor.com/t/grokbot-slack-channels-cant-load-skills-and-bot-scoped-saving-fails-sand-7050/178547（Colin，2026-11-16、11-23） | 官方人员加用户 |
| F-tpl | https://forum.cursor.com/t/grok-bot-templates-preview-shows-skills-but-the-export-ships-skills-skills-are-never-delivered/169911（mohitjain，SpaceXSITeam；用户 #1、#20） | 官方人员加用户 |
| F-tricks | https://forum.cursor.com/t/making-grok-bot-skills-cheaper-and-more-reliable-eight-measured-tricks-plus-what-native-support-could-do/178929（用户 avwest，2026-11-20） | 第三方实测 |
| F-ctx | https://forum.cursor.com/t/grok-bot-context-window-size-and-token-accumulation-logic-in-pro/171540（经 T-laurel 转引，未逐字复核） | 官方人员（转引） |
| X-tinka | https://x.ai/bot/marketplace/bots/tinkabot（跳转到 grok.com/marketplace/bots/tinkabot） | 公开模板页 |
| X-notion | https://x.ai/bot/plugin/404 | 公开插件页 |
| X-cmem | https://docs.claude-mem.ai/grok-bot | 第三方 |
| T-laurel | https://truelaurel.com/topics/grok-bot/sources/ | 第三方整理 |
| B-skills | https://docs.grok.com/build/agents-window/skills.md | 官方文档（Grok Build，不是 Grok Bot） |
| B-plugref | https://docs.grok.com/build/agents-window/reference/plugins.md | 官方文档（Grok Build） |

没打开成功的：https://x.ai/legal/bot-sharing-terms（被 Cloudflare 拦截，返回 403），所以模板分享条款里是否约束配置的使用方式，**不确定**。

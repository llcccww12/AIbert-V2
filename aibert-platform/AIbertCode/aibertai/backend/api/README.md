# API

OpenAPI 源文件按调用方分为 `admin.yaml` 和 `agent.yaml`。管理后台接口统一维护在 `admin.yaml`，工作 Agent 接口统一维护在 `agent.yaml`，不再按业务模块拆分或生成合并文档。

每个接口必须声明请求体、成功与错误响应、响应 JSON Schema，并为字段补充类型、约束和说明；不能只记录状态码和响应描述。契约字段以实际 HTTP DTO 为准，密钥等不返回的敏感字段需要明确说明。

## 手机扫码配对

手机首次登录可用扫码配对替代浏览器授权：桌面端使用带 `device:manage` 的 Bearer 调用 `POST /oauth/pairing`，生成 60 秒有效的二维码；手机调用 `POST /oauth/pairing/{pairingID}/join` 换取八位配对码，用户在桌面端输入后调用 `POST /oauth/pairing/{pairingID}/approve` 批准，手机再以 `grant_type=urn:monkeyai:params:oauth:grant-type:pairing_code`、`client_id=monkeyai-mobile`、`device_code` 和原始 `code_verifier` 兑换账号级 token。桌面端可通过 `GET /oauth/pairing/{pairingID}` 查询状态并展示手机信息。

二维码固定为 `<公开服务地址>/app-link/scan/`，只包含 `v=1`、`server`、`id`、`secret` 四个参数，server 来自服务端公开地址。join 严格校验 JSON，最多 16 KiB；二维码过期、secret 错误与不存在统一返回 `404 pairing_not_found`。join 后窗口延长到当前时间后 60 秒，硬上限为创建后 180 秒。手机每 5 秒轮询，遇到 `slow_down` 再增加 5 秒；状态并发变更占用配对锁时返回可重试的 `authorization_pending`。所有配对响应均为 `Cache-Control: no-store`。

四条安全约束：二维码 secret 只存摘要、只返回一次；PKCE S256 在 join 时绑定；配对码错五次整条作废；改密时同事务把未兑换的 pending、joined、approved 配对置为 `denied`。配对是一次性的，不形成长期设备绑定。手机固定取得 `device:connect files:read files:write resources:manage session:control session:read`，沿用现有刷新、取票与 ACP 流程，不取得设备管理或发布权限。

创建与批准在用户锁下复核 Bearer。兑换先锁用户，再以 `NOWAIT` 锁配对，并条件消费，避免与改密的「配对 → 用户」锁序互相等待；改密拿到用户锁后仍复查期间新建的活动配对（pending、joined、approved），必要时返回 `409 authorization_changed` 并回滚。上线前执行迁移 `000037_oauth_pairing`。

## 本人账户设置

浏览器会话接口统一在 `admin.yaml` 记录。`GET /api/auth/v1/profile` 返回当前用户、`custom_avatar_url`、`synced_avatar_url`、`has_password` 和 CSRF 令牌。本人修改无需管理员角色；上传、清除和修改密码都必须携带 `X-CSRF-Token`，有 Origin 时还需匹配公开服务地址。

- `PUT /api/auth/v1/profile/avatar`：直接发送 JPG/PNG/WebP 图片二进制，最多 5 MiB、2500 万像素、单边 8192 像素；服务端完整解码校验后写入现有 S3 存储，并更新自定义头像。
- `DELETE /api/auth/v1/profile/avatar`：仅清除自定义头像，恢复最新 OAuth 同步头像或客户端默认头像。
- 桌面端使用 Bearer access token 调用 `PUT /api/v1/me/avatar` 与 `DELETE /api/v1/me/avatar`（`agent.yaml`），校验、存储与响应同上，不需要 CSRF；runtime 用途令牌不可调用。
- `POST /api/auth/v1/profile/password`：发送 `current_password`、`new_password`。校验当前密码，新密码至少 12 个 Unicode 字符且不超过 1024 字节；每用户每 15 分钟最多 10 次校验。成功时事务内撤销旧会话、OAuth 授权/令牌、授权码、已批准但尚未兑换的设备授权、未兑换的手机配对和验证码，并轮换当前浏览器 Cookie。客户端保留当前登录并使用响应的新 CSRF 令牌。密码登录、授权码兑换和浏览器授权提交在用户记录加锁后复核凭据；遇到并发新增设备批准时返回 `409` 并回滚本次修改，客户端可重新提交。

所有用户头像输出均优先取非空的 `users.custom_avatar_url`，再取 `users.avatar_url`。OAuth 继续只更新后者，不覆盖用户自定义头像。`/api/auth/v1/avatars/{userID}/{avatarID}` 提供带随机版本号的当前图片，不需要 Cookie，供浏览器和客户端展示；已清除或替换版本返回 404。部署前须执行迁移 `000036_user_profile_add`。未设置密码的 OAuth 账号通过现有登录页验证码重置流程设置密码，不能跳过当前密码校验直接设置。

## 错误与国际化

Agent 与管理资源 API 沿用 `{error: {code, message, references}}`，不新增 `reason`。`code` 是稳定的业务错误分类，供调用方做业务判断；`message` 由服务端完成国际化，可直接展示，不需要客户端再次翻译，也不能匹配其文本判断业务。细分 OAuth 元数据缺失/无效、不支持动态注册、注册被拒绝、Token 响应异常，以及 MCP 超时、DNS、TLS、地址限制、上游认证/权限/限流/服务故障。未识别的内部错误由服务端转换为通用的本地化提示，不透传请求 URL 或上游正文。

`Accept-Language` 支持简体中文和英文（同语种变体归并），缺省或不支持的语言回退 `zh-CN`；响应提供 `Content-Language` 和 `Vary: Accept-Language`。错误文案末尾追加 `[trace_id: <Trace ID>]`，客户端仅展示 message 也能提供链路编号。编号直接采用当前 OTel Trace ID；日志记录同一 `trace_id` 和对应的 `span_id`，并保留既有的 `request_id` 和 `X-Request-ID`。现有 `references` 继续承载各接口约定的恢复字段。

服务端生成的业务错误统一通过 `internal/web` 构造和渲染，i18n 词表与语言协商位于其内部；普通资源、认证、设备、设计资源、模型、设置、审计、计费及统计共用该运行时。OAuth 的 `error_description`、MCP JSON-RPC 和设备消息帧保留原协议结构。服务生成的模型/媒体网关错误及 404、405、未提交响应前的 500 错误也统一接入。

`web.Error` 提供稳定 code、HTTP 状态、受控文案及错误链，`WithCause` 保留原始错误供内部诊断，不将 cause 输出到客户端。框架的 Go 1.27 泛型路由适配器统一解码、校验、序列化和错误输出；API Key Agent 接口已迁移到该适配器。HTTP 错误摘要与底层诊断分别记录：默认 WARN 级别可查询 4xx 和 HTTP 200 内的受控协议错误，5xx 使用 ERROR；设备消息错误逐条记录，不等待连接关闭。

HTTP 入口按 W3C Trace Context 接续或创建 OTel server span。默认使用不采样、无导出器的 Provider，仅提供合法的链路编号；宿主可通过 `WithTracerProvider` 注入采样和导出配置。未采样不会影响错误日志和排查编号。

公共词表同时按稳定错误码和已知具体文案提供翻译，避免同一 `invalid_request` 下的不同校验原因被折叠。未识别的内部错误使用安全的本地化兜底，不回显内部原文。上游透明代理内容、用户内容、机器状态和仅含错误码的协议帧保持原样，不进行响应正文后处理。

授权状态轮询和连接状态沿用既有数据结构，不新增错误码或请求编号的持久化字段。OAuth 回调和连接测试当次 HTTP 错误响应返回具体 `code` 和本地化 `message`；后续轮询保留原有状态语义，历史 `last_error` 文本保持原有行为。本次无需数据库迁移。

模型网关和 MCP JSON-RPC 保留各自的错误协议。

## 模型概览的消息使用分布

`GET /api/admin/v1/statistics/models/overview` 同时返回模型指标、90 天趋势和 `message_distribution: {from, until, total_messages, models: [{id, name, messages}]}`。分布来自有效根会话上报的消息，按消息开始时间统计滚动 24 小时，包含所有结果；与会话分析的消息口径一致，缺失模型为 `id/name: null` 的未知项。同名模型按不同 UUID 分别计数，模型停用或软删除保留历史用量，名称优先取展示名称，其次上游模型名称。

数据与其他模型指标来自同一只读快照、同一 `generated_at`，模型页一次请求获取整个页面。无消息时 `total_messages` 为零、`models` 为空数组；不通过模型调用次数生成消息分布。不返回模型配置、密钥、用户资料或消息正文，无需数据库迁移。

## 会话分析概览

旧 `/api/admin/v1/statistics/tasks/overview` 已移除。模型页面只查询模型概览，会话页面只使用下面的完整概览接口。

`GET /api/admin/v1/statistics/session-reporting/sessions/overview` 为“数据分析 → 会话”提供完整页面数据，仅管理员可读，不接收查询参数，响应为 `Cache-Control: private, no-store`。接口在 15 秒超时的只读 RepeatableRead 快照中，以同一服务端时间返回总量、90 天北京时间自然日趋势和滚动 24 小时统计，无需数据库迁移。

口径与会话历史、消息历史一致：只计已上报的有效根会话，排除子会话、占位、未上报、已删除、已清理和未来开始的会话；历史所属用户被停用或软删除不会丢弃会话记录。消息按 `session_turns.started_at` 计入左闭右开的窗口，模型调用不作为消息。耗时为各消息开始到结束的秒数；每会话消息数只计窗口内消息，并按有消息的会话等权计算。P10/P90 均取排序后第 `ceil(N * p)` 个值，无样本时平均值及百分位为 `null`。

`last_24h.models` 按模型 UUID 汇总，同名模型不合并，缺失模型为 `id/name: null` 的未知项；包含停用及软删除模型的历史用量。返回值不包含消息正文、用户资料、模型地址或密钥。完整字段见 `StatisticsSessionOverview`。

## 历史列表分页

`GET /api/admin/v1/statistics/history`（任务历史）和 `/api/admin/v1/statistics/conversations`（对话历史）返回 `{items, page, page_size, has_next}`，不再返回 `total`。每页最多读取 `page_size + 1` 条判断下一页，去掉总数及逐任务轮次 COUNT；超出末页时返回请求页码和空数组。任务行的 `turn_count` 读取已维护的缓存，存量后台校准期间为 `null`。原有筛选、时间范围和稳定排序继续生效。前后端需同步发布，深 OFFSET 与模糊搜索仍有独立成本。

轮次月分区、计数校准及运行操作见 [运行方案](../../design/session-turn-monthly-partitions.md)。

## Agent 资源读取

Agent 使用 OAuth access token 按资源类型读取，整体 `GET /api/v1/config` 已移除，不提供兼容聚合入口。

| 方法与路径 | 响应字段 |
| --- | --- |
| `GET /api/v1/settings` | `version`、脱敏 `settings` |
| `GET /api/v1/models` | `version`、`models`、`model_gateway` |
| `GET /api/v1/skills` | `version`、`skills` |

各接口返回独立的 `ETag` 和 `Cache-Control: private, no-cache`；携带该接口上次的 `If-None-Match`，可见内容未变时返回 `304`。`version` 是实际下发内容的 SHA-256 摘要，空资源列表为 `[]`。客户端按服务端、用户和接口隔离缓存，收到 `200` 后替换该类资源，不能继续使用响应中已移除的授权项。旧的全局 `schema_version`、`updated_at` 不再下发。

设置与模型由各自业务服务读取。技能目录根据当前用户授权返回可用技能和标签，支持目录标题与简介的多语言字段。

模型列表中的 `model_gateway.base_url` 为代理 `/v1` 地址，`authentication` 固定为 `api_key`。资源解析和技能包下载保持各自的权限规则。

模型列表每项的 `id` 为平台内部模型 UUID，`model` 为 `model_id@id` 格式，由数据库 `models.model_id` 中配置的上游模型名称与内部 UUID 拼接。调用模型代理时，请求体的 `model` 参数使用列表项的 `model`，由代理精确定位配置、检查权限并转换为上游模型名称；代理仍支持直接使用内部 UUID 或原始模型名称。

## 生图模型网关

模型列表的 `kind` 为 `text`、`image` 或 `video`。生图模型返回已开放的 `image_config`（平台统一的 1K/2K/4K 画质子集、比例、默认值和操作等能力）与 `image_pricing.rates: [{quality, credits_per_image}]`。每个开放画质各自配置最终单张积分价，金额为最多六位小数的非负十进制字符串，允许免费档位；宽高比及生成/编辑操作不参与定价。管理表单自动启用协议支持的全部画质与比例，并要求各档价格完整填写。供应商适配器按上游模型在代码中完成参数映射。调用前使用该模型的可用能力校验，并按服务端报价预留积分。

已有基础积分和画质倍率配置按原定点乘法与舍入规则换算为各档单张价格返回，新配置直接保存 `rates`。服务端兼容接收旧配置，但禁止与新价格格式混用。价格保存在现有 JSON 字段中，不需要数据库迁移，不重写既有计费快照或历史账单。

生图使用与文本代理相同的调用密钥，`X-Api-Key` 优先于 `Authorization: Bearer`；必须具备 `model:invoke` 权限。以下接口均以 `/v1/images` 为前缀，不接受 Agent OAuth access token，也**不兼容同路径的 OpenAI Images 同步响应**：

| 接口 | 用途 |
| --- | --- |
| `POST /v1/images/inputs` | 上传一张不超过 16 MiB 的 PNG/JPEG/WebP 参考图，返回 24 小时有效的 `file_id` |
| `POST /v1/images/generations` | 创建生图任务；请求体含 `model`、`prompt`、可选 `quality`/`aspect_ratio`/`count`/`reference_images`；返回 `202` 和本地任务 ID |
| `POST /v1/images/edits` | 编辑任务；另外要求 `images: [{file_id}]`，可选 `mask`，仅在模型公布 `edit` 操作时可调用 |
| `GET /v1/images/tasks/{id}` | 查询当前调用密钥所属用户的本地任务状态、用量与图片地址 |
| `GET /v1/images/outputs/{id}` | 用同一调用密钥下载归档图片；其他用户、过期或不存在时返回 `404` |

生成和编辑支持 `Idempotency-Key`；相同键与相同请求哈希返回同一任务，不会重复扣费，不同请求哈希返回冲突。本地账户不冻结预估积分；明确失败或审核拒绝不扣费，部分成功按实际归档张数结算；结果未知不提前扣费，等待上游查询或人工核查。图片保留 30 天，到期后任务与账单记录继续存在，结果地址不再可用。管理后台的测试表单需要管理员自行填写具备模型权限的调用密钥，测试可能产生上游费用。

## 上游文本模型查询

`POST /api/admin/v1/models/discover` 仅供管理员使用，请求提供 `base_url`、文本 `protocol` 和 `api_key`，返回 `{models: [{id}]}`。服务端在 Base URL 路径后拼接 `/models`，例如 `https://provider.example/v1` 查询 `/v1/models`。OpenAI Chat Completions 和 Responses 使用 Bearer 密钥，Anthropic 使用 `x-api-key` 和 `anthropic-version`。

编辑已有系统文本模型时，可传 `model_resource_id` 并省略或留空 `api_key`，在服务端沿用已保存的密钥。可选 `proxy_id` 使用网络代理，空字符串直连。请求 15 秒超时，不跟随重定向，合并分页、排序去重，最多 2000 个模型及合计 2 MiB 上游响应；错误不透传上游响应正文，接口返回 `Cache-Control: no-store`。前端在名称输入框按钮中打开列表，加载时仅显示一行 spinner，关闭时取消请求，选择后沿用展示名称跟随规则。

## 用户模型与分享

以下接口均使用 Agent OAuth access token：`Authorization: Bearer <access_token>`，完整契约见 `agent.yaml`。模型代理调用仍使用独立的调用密钥。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/v1/users?q=<用户名或邮箱>&limit=20` | 查找有效接收用户，返回 `users: [{id, name, email}]` |
| `GET /api/v1/groups[?q=<分组名称>&limit=20]` | 未提供 `q` 时列出全部分组；传入 `q` 时查找分享分组，包含名称匹配的虚拟根组，返回 `groups: [{id, name, parent_id}]` |
| `GET /api/v1/models` | 获取可用模型及代理信息，支持独立 ETag |
| `POST /api/v1/models` | 创建个人模型，所有者取当前登录用户 |
| `GET /api/v1/models/{modelID}` | 读取自己的模型配置用于编辑，不返回密钥原文 |
| `PUT /api/v1/models/{modelID}` | 更新自己的模型，省略或留空 `api_key` 保留原密钥 |
| `DELETE /api/v1/models/{modelID}` | 删除自己的模型并清除分享授权 |
| `POST /api/v1/resources/shares` | 将一批自有资源追加分享给用户或分组 |
| `DELETE /api/v1/resources/shares` | 撤销指定资源与用户或分组之间的分享 |

创建个人模型的请求示例：

```json
{
  "model_id": "upstream-model-name",
  "display_name": "我的模型",
  "protocol": "openai_chat_completions",
  "base_url": "https://provider.example.com/v1",
  "api_key": "上游密钥",
  "advanced_config": {
    "context_window_tokens": 128000,
    "max_output_tokens": 8192,
    "supports_vision": true
  }
}
```

分享和撤销使用同一请求结构，成功返回 `204`：

```json
{
  "resources": [
    {"type": "model", "id": "11111111-1111-4111-8111-111111111111"},
    {"type": "model", "id": "22222222-2222-4222-8222-222222222222"}
  ],
  "user_ids": ["33333333-3333-4333-8333-333333333333"]
}
```

资源限 1—100 项，`user_ids` 与 `group_ids` 合计限 1—100 项，重复项会去重。当前允许 `type=model`、`type=rule`、`type=skill`、`type=connector`、`type=expert`、`type=kb`；其他资源通过显式注册 `resource.Shareable` 接入。任一资源非本人所有、接收用户无效或真实分组不存在时整批回滚。非知识库分享仅授予使用权限，接收方不能修改、删除或转分享；知识库可指定 `access_level=read_only/read_write`，读写包含内容删除，但不包含转授权或整库管理。个人模型的积分倍率由服务端管理，创建时为 `1`。

分享到根分组时传入 `"group_ids": ["00000000-0000-0000-0000-000000000000"]`，表示授予当前系统全体用户（包括后续新增用户）使用权，不展开成员快照。可同时指定其他用户或分组；撤销根分组分享仅删除全员授权，独立的用户和分组授权继续生效。所有者目录和详情通过 `shared_groups` 回显根节点，其名称来自 `branding.workspace_name`，`parent_id` 为 `null`。分组搜索按根节点名称匹配，匹配时优先返回且计入 `limit`。

Agent 模型列表包含 `ownership_type`（固定为 `system` / `user`）及 `user: {id, name, email}`。`ownership_type` 仅表示资源归属，分享不会改变它；自己的模型和别人分享的模型均为 `user`，通过 `user.id` 与当前用户 ID 的比较区分。管理员在用户侧创建的个人模型同样为 `user`。自己的用户模型返回 `shared_users: [{id, name, email}]`，未分享时为 `[]`；收到分享的用户模型返回 `creator: {id, name, email}`，不展示其他接收人。系统模型不返回这两个字段。分享范围或创建者展示信息变化会影响模型目录 ETag；撤销、删除后的新列表请求和代理调用会重新检查权限。

个人知识库通过 `POST /api/v1/kb` 创建，`GET/PUT/DELETE /api/v1/kb/{id}` 中只有详情对接收方开放。所有者使用同一分享接口，`resources[].type` 为 `kb`。接收方按只读或读写授权使用内容；读写可以新增、编辑、移动和删除文档，不能转分享、修改库设置或删除整库。所有者目录与详情返回 `shared_users`、`shared_groups`，详情的 `grants` 包含逐主体的 `access_level`。撤销或删除后，接收方的读取和检索立即重新检查权限。

技能与工具（Connector）的管理详情及授权接口中，每条 `grants` 保留 `user_id`，并返回只读的 `user: {id, name, email}`；分组、全员授权或已删除用户的 `user` 为 `null`。停用用户仍保留展示信息，便于撤销授权。

个人技能和 Connector的所有者目录及管理详情返回 `shared_users: [{id, name, email}]`，未共享时为 `[]`，排除已删除用户。接收方和系统资源目录不返回此字段；用户名或邮箱变化会更新所有者目录的 ETag。个人 Connector 共享后，接收方可发现和调用工具；独立认证仍使用接收方自己的凭证，不复制所有者凭证，也不开放连接的管理权限。无认证连接可直接使用；撤销后目录、图标、工具读取、认证和网关请求立即重新检查权限。


可用列表仅下发启用的模型。上游地址和密钥不会下发给分享接收方；所有模型密钥都不在 API 响应中返回。管理员在 Agent 侧也需要得到分享才能使用他人的个人模型。

## 操作审计

`GET /api/admin/v1/audits` 仅管理员可访问，支持 `actor`、`ip`、`params`、`category`、`result`、`since`、`until`、`page` 和 `page_size`，返回 `{items, total, page, page_size}`。时间范围左闭右开，默认每页 20 条，最多 500 条。相同时间的记录按 ID 倒序稳定分页。

审计覆盖通过管理员鉴权的后台写请求，以及管理员密码登录和浏览器退出。OAuth 跳转及回调、Agent 日常请求和模型代理流量不在本次 HTTP 管理审计范围内；已有独立业务审计继续保留。未认证登录尝试的用户 ID 为空，认证成功后保存真实用户快照。

已有事务内业务审计继续与变更原子提交，并通过服务端生成的 `request_id` 关联请求；完成时补齐脱敏参数和 HTTP 结果。没有事务审计或事务已回滚时补录请求事件，批量操作保留每个目标的事件。后置补录失败会记录带请求 ID 的服务日志，不改变已返回的业务结果；此机制不能保证数据库不可用或进程在业务提交后崩溃时仍保存补录事件。

请求参数采用字段白名单，密码、密钥、凭证、Header、OAuth Token、URL、内容正文及未知配置默认脱敏。JSON 捕获最多 64 KiB，超限、无效 JSON 和上传文件仅记录省略标记；失败原因只保存标准 HTTP 状态说明。来源 IP 取实际连接地址，不信任任意转发头；部署在反向代理后时显示代理地址。历史记录中未采集的 IP、请求 ID 等字段展示为空。

## 资源所有者

模型和技能的公开回包使用 `user: {id, name, email}`。系统资源的 user 表示创建者，个人资源表示所有者。客户端使用 `ownership_type` 和 `user.id` 判断归属，服务端按数据库归属与授权检查访问。

## MCP

平台托管连接器目录、管理接口、OAuth 回调和连接器网关已下线。知识库提供独立的 `POST /mcp/kb`，接受具有 `mcp:invoke` scope 的密钥，并按调用用户的知识库权限执行。桌面用户可在「设置 → 工具」直接配置自己的 MCP 服务。

### 知识库读写权限

系统库管理员可为个人、分组或全员配置只读/读写；客户端及 MCP 使用真实调用者的有效权限，多个来源取最高权限，分组包含下级成员。客户端目录和详情返回 `permissions`，其中 `can_write_content` 表示内容写入能力，不等于 `can_manage_permissions` 或整库删除能力。停用库拒绝普通成员内容操作。

- `GET /api/v1/kb/permissions/list?kb_id=...`、`PUT /api/v1/kb/permissions/update`：个人库所有者管理完整授权清单，更新须携带知识库版本 `If-Match`，复用现有 revision。每个主体独立一条记录，更新保留 ID。新主体省略权限默认只读，已有主体省略权限保留原值。系统库授权仍由管理端通用授权接口管理。
- 协作编辑/移动须提供文档 `expected_revision`；REST 更新也可使用 `If-Match`，REST 删除使用 `If-Match`，MCP 更新/删除使用 `expected_revision`。版本缺失返回 428、冲突返回 412、只读写入返回 403。本人个人库保留旧无版本调用兼容。
- 文档移动、删除分别使用 `POST /api/v1/kb/{id}/documents/move`、`POST /api/v1/kb/{id}/documents/delete`，body 接收 `ids`（单条也使用数组，最多 200 项），协作调用使用 `expected_revisions` 逐项携带版本。重新学习使用 `POST /api/v1/kb/documents/restudy`，body 为 `kb_id`、`ids`。三个接口返回 `succeeded/failed`；管理端重新学习路径为 `/api/admin/v1/kb/{id}/documents/restudy`。移动时 `prev_id/next_id` 仅适用于单条排序。MCP 原有三个工具同样支持 `ids`，兼容旧 `document_id` 调用。
- 文档返回 `updated_by_user_id`、`content_updated_at`；旧数据未知值为 null。部署依赖 `000041_kb_permissions` 元数据字段增量迁移。

### 知识库图标

管理端及客户端的知识库创建、更新接口兼容原有 JSON，并支持 `multipart/form-data`：`metadata` 为原有字段组成的 JSON 字符串，`avatar` 必须且仅包含一个图片文件。支持 PNG、JPEG、WebP，文件最多 1 MiB；不修改图标时使用 `application/json` 请求，保留原图。客户端仍仅允许个人库所有者修改库信息与图标，内容读写授权不包含此权限。

知识库列表与详情返回 `avatar_path`，通过管理端 `/api/admin/v1/kb/{id}/avatar` 或客户端 `/api/v1/kb/{id}/avatar` 读取，均检查相应身份与知识库访问权限，不公开存储地址。无图标时使用默认图标。

增量迁移 `000041_kb_permissions` 在 `knowledge_bases` 新增 `avatar_s3_key text NOT NULL DEFAULT ''`，历史知识库默认为无自定义图标，不改变原有业务数据。该迁移回滚会删除图标存储键及文档修改元数据字段，不删除知识库及其内容。

## 成员个人订阅权限

管理员在成员账户详情中设置权限。使用现有管理员会话向 `PATCH /api/admin/v1/users/{userID}` 发送 `{"allow_personal_subscriptions":true}` 授权，发送 `false` 撤回。调用沿用成员编辑审计。旧版成员编辑请求省略此字段时保留原值。管理员成员列表和详情均返回权限状态。成员使用 Bearer 调用 `GET /api/v1/me` 获取本人实时生效的布尔值，既有令牌也可读取最新值。默认值为 `false`，需要数据库迁移 `000061_user_personal_subscriptions_add`。

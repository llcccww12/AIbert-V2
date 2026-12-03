# AIbert 本地联调

AIbertAI 源码快照来自 `AI平台桌面端-20261122` 的 `d9d4445`，放在本工作区的 `aibert-platform/` 下。后台启动使用本地数据库和对象存储。数据、生成的管理员密码和日志保存在 `${TMPDIR:-/tmp}/aibert-platform-dev/`。可用 `AIBERT_DEV_STATE_DIR` 指定其他隔离状态目录。未设置时，找不到新目录但已经存在旧联调状态的部署会继续复用旧目录。

## 启动

开发机需要 Go、PostgreSQL（带 pgvector）、RustFS 和 migrate。启动脚本优先用 PATH 上的 RustFS 和 migrate，也可用环境变量 `AIBERT_DEV_RUSTFS`、`AIBERT_DEV_MIGRATE` 指定路径。在本机已把这两个可执行文件放进测试状态目录的 `bin/`。

首次拉取后，在 `aibert-platform/AIbertCode/aibertai/admin` 执行 `pnpm install --frozen-lockfile`。AIbert 的依赖按仓库开发文档安装。

在仓库根目录分别打开终端，运行以下命令：

```bash
bash scripts/aibert-dev/start-backend.sh
```

```bash
node scripts/aibert-dev/model-fixture.mjs
```

```bash
node scripts/aibert-dev/admin-fixture.mjs
bash scripts/aibert-dev/start-desktop.sh
```

- 管理后台地址为 <http://aibert.localhost:15183/console/statistics/models>。这个本地域名使浏览器登录状态与其他 localhost 服务隔离。测试邮箱为 `admin@aibert.test`，密码在测试状态目录的 `secrets` 文件的 `admin_password` 项。
- 完成下方的邮件设置后，启动桌面端进入工作台，点击左下角「登录」，在浏览器打开的「服务器地址」页填写 `http://aibert.localhost:15183`，点击「继续」，使用后台启用的登录方式并完成授权。在新建任务的模型选择器中选「AIbert local fixture」并发送测试消息。回复为 `AIBERT-E2E-OK`。
- 「客户端统计」会出现 AIbert Desktop 的登记记录。「模型统计」应新增 1 次调用、17 个输入 token、8 个输出 token。也可用 `node scripts/aibert-dev/admin-fixture.mjs --usage` 查看用量统计。

## 邮箱验证码联调

隔离后台启动后，在独立终端运行 `node scripts/aibert-dev/email-fixture.mjs`，再运行：

```bash
node scripts/aibert-dev/admin-fixture.mjs --email-login desktop-otp@aibert.test
```

从桌面端打开浏览器登录，用该测试邮箱请求验证码。测试 SMTP 只监听本机，收件域名为 `aibert.test`。验证码文件保存在联调状态目录下的 `email-capture/desktop-otp@aibert.test`，只允许当前用户读取。验证码一次有效，请在隔离后台的登录页输入。

使用实际邮箱时，在该环境的管理后台打开「其他设置」，在「邮件设置」填写发件地址和 SMTP 参数，再在「登录方式」启用邮箱验证码。是否允许新用户通过验证码自动注册可在同一栏配置。

私有化部署时，在浏览器的服务器地址页填写与后台 `PUBLIC_URL`（直接运行 Go 服务时为 `AIBERTAI_PUBLIC_URL`）一致的完整根地址，保留必要端口。地址支持 HTTPS，回环和私网 IPv4 也支持 HTTP。桌面授权、设备登记和模型调用使用同一服务器。首次授权会把本地工作台绑定到该服务器和账号；再次登录沿用该地址。应用内更新源由打包配置管理，见下方说明。

AIbert 私有化客户端使用后台启用的登录方式。构建排除上游端点清单下载器、TapDB SDK 和日志上传模块。桌面端保留本地日志、诊断脱敏和配置的 AIbert 更新源。后台配置的模型、连接器和 SMTP 由部署方管理。

## 联调范围

桌面启动脚本使用独立的 `AIbertGlobal-dev2-aibert-mvp` 数据目录和 `AIbertDev` 钥匙串身份。任务链接使用 `aibert://`，未打包的 Electron 开发实例在应用内处理这些链接。外观设置提供 AIbert 默认主题、四款 Dock 图标和五张新壁纸。浏览器授权使用 OAuth PKCE，桌面端把模型密钥写入该实例的凭证存储。工作台沿用本地会话模式。授权通过后，侧栏显示后台账号姓名，账号菜单提供设置入口。客户端恢复已有授权时沿用该账号，未授权时侧栏显示登录入口。凭证有效期由后台决定。在「设置 → 通用」修改头像会保存至后台账号资料。

上游模型响应来自本机固定夹具，网关鉴权、流式转发和用量记录走真实 AIbert 后端代码。请在此联调实例选用「AIbert local fixture」模型。客户端登记包含平台、版本等基础信息。登录并授予设备验证与会话上报权限后，在「客户端分析」可查看在线状态，在「任务历史」可查看任务编号、时间和结果。旧会话需重新登录授权一次。刷新后台客户端列表可核对上线或离线。

任务上报遵循已绑定后台的「会话上报」设置。这条上报链路只发送设备和任务标识、轮次时间及结果。设备使用只验证身份和维持心跳的连接，退出客户端或登出后断开。 桌面登出先向已绑定的后台撤销当前 OAuth 授权，收到确认后清除本地授权并退出。后台暂不可达时，客户端保留授权以便用户重试。未上报成功的任务状态会在重连后补报。

桌面端「更多 → 问题反馈」和聊天栏的 `/issue` 都打开同一份表单。提交后可在隔离后台「其他设置 → 用户反馈」核对分类、内容、评分和用户主动选取的截图。表单使用已绑定的服务器地址，登录授权保存在平台安全存储中。旧版登录未保留该授权，升级后首次使用反馈时需重新登录。

## 企业共享群聊

部署新版后台并应用群聊迁移 57–59 后，更新桌面端。使用 Compose 部署时，`up` 命令执行数据库迁移。同事各自使用账号登录同一个企业服务器。本机联调地址为 `http://aibert.localhost:15183`。在 Linux 部署时使用同事电脑可以访问的 HTTPS 地址，并让后台 `PUBLIC_URL` 与桌面登录地址一致。反向代理将 `/api/v1/project-chat/v1` 转发到后台，允许 `/ws` 的 WebSocket 升级，并支持发送至少 25 MiB 的请求体。部署脚本见 [stack.sh](../../aibert-platform/AIbertCode/aibertai/deploy/stack.sh)。

从桌面侧栏「伙伴」旁的加号新建群聊。群主通过「邀请 → 企业员工」按姓名或完整账号 ID 搜索并直接添加同事。列表显示账号 ID 末尾用于区分同名员工。群主也可生成链接让同事自行加入。加入后，同事使用自己的账号发消息和查看群历史。群成员可在「邀请 → AI 伙伴」中添加本人拥有的伙伴。私有群聊支持将伙伴加入成员名单。通过群聊标题栏的「项目空间」按钮，在独立窗口中打开以下页面。

| 页面 | 使用方式 |
| --- | --- |
| 分工看板 | 群主新建任务、指定当前群成员为负责人并设置截止日期。所有群成员可以查看待办、进行中和已完成任务，按「我负责的」或「未分配」筛选。点击任务标题查看完整说明。群主和任务负责人可以从卡片右上角菜单更新进度。 |
| 项目文件 | 群主可批量上传这台电脑上的项目资料和 AI 生成的 Word、Excel 等文件。单个非空文件最大 25 MiB。成员可以下载，群主可删除文件。 |
| 纪要 | 群主可直接编辑 Markdown，也可以选择起止时间后点「从群聊整理草稿」。草稿经群主审阅并保存后成员可见。草稿会带上实际处理的首尾消息时间和条数。 |

纪要整理默认从当天零时整理到现在，也可以选择最多 30 天的历史时段。客户端按时间顺序分批读取群文字和话题回复，逐批归纳后合并。单次最多检查 320 条消息和约 80 KB 的文字输入。超限时提示缩短时间范围，群主可以按周、天或小时分开整理并归档。整理使用桌面端为此功能配置的模型。

消息、分工、纪要和文件索引保存在企业后台的 PostgreSQL 中，文件内容保存在配置的私有对象存储中。备份和迁移需包括数据库与对象存储。群成员权限应用到每次列表、下载和写操作。群归档后，项目空间可查看已有资料和任务。旧版客户端仍可通过群设置查看项目材料。

联调时使用至少两个企业账号，分别确认入群、实时消息、历史、群主归档文件、成员下载、负责人更新状态和非群成员访问受限。

## 桌面安装包与更新

在 Windows 构建机上，使用以下命令生成 AIbert 本地测试安装包。

```powershell
$env:VITE_ALBERT_BRAND = '1'
pnpm --filter desktop release:package -- --platform win32 --region global
```

归集目录为 `apps/desktop/release/artifacts/aibert/<地区>/<版本>/<平台与架构>/`。Windows 安装后的主程序是 `AIbert.exe`，随包提供 `aibert-updater.exe`。Windows 安装版首次启动注册 `aibert://`，macOS 在 Info.plist 声明协议，Linux `.deb` 在桌面入口声明协议。

私有桌面包使用 AIbert 发布者名称。Linux 发行包可在构建时用 `AIBERT_DEB_MAINTAINER` 指定部署方的维护者名称和联系邮箱。随包许可证与第三方署名见 [LICENSE](../../LICENSE) 和 [NOTICE](../../NOTICE)。

桌面交付可以独立于 iOS 和 Android 发布。macOS 用量小组件会编译 `apps/mobile/plugins/usage-widgets`
中的共享 Swift 源码。若要拆分手机源码，先迁移这部分共享文件并更新两个构建入口。
小组件需要完整 Xcode 提供 App Intents 和资源编译工具。只有 Command Line Tools 的本机，可在打包时设置
`CINDY_DESKTOP_WIDGETS=0`，生成不含小组件的本地联调包。

无版本包用于手动安装测试。有版本的 Windows 和 macOS AIbert 包通过构建时的 `AIBERT_UPDATE_BASE_URL` 使用自己的 HTTPS 更新源，更新清单和 `aibert-*-hotfix.zip` 应放在该地址下。更新源未配置的安装包需要手动替换一次才能启用应用内更新。发布前在目标系统验证新装、深链唤起、旧 AIbert 版本升级及失败回滚。回滚包使用上一版 AIbert 构建。安装目录、深链和更新流程的约束见 [更新器规则](../../docs/dev-rules/desktop-updater.md)。

本地更新源为 `http://127.0.0.1:15183/api/public/v1/desktop-releases`。本机 macOS 联调包使用 `dev` 构建区域及非零版本号，设置 `VITE_ALBERT_BRAND=1`、`AIBERT_DESKTOP_ISOLATED_RELEASE=1`。隔离包先显示工作台，登录时在浏览器选择服务器。验证更新时，将 `AIBERT_UPDATE_BASE_URL` 指向这个回环更新源。源码开发版 `0.0.0` 点击火苗会打开最新已发布版本的更新说明，尚未发布时提示「暂无更新公告」。安装验收使用有版本的隔离包。

启动隔离后台后，从仓库根目录发布已有的 AIbert 更新包。macOS 隔离构建满足上一段的配置时，ad-hoc 签名流程会同时产出手动安装 ZIP 和 `hotfix.zip`。第二个参数为可选的更新说明 JSON，版本号须和包一致。

```bash
node scripts/aibert-dev/publish-desktop-release.mjs <build-info.json> [更新说明.json]
```

发布脚本核对完整安装包和应用内更新包的长度与 SHA-256，将两份归档写入后台的 `desktop-releases` 目录，最后原子更新该平台的清单。同版本包的字节须保持一致。新清单只能向前发布。后台从清单生成首页的下载索引，未安装客户端的用户可从登录页直达首页下载区。移动端和未接入发布源的平台仍使用站点原有的下载配置。

### 私有账号的独立中转

桌面版「设置 → 远程连接 → 连接线路」可以选择账号中转、这台电脑当中转、部署到自己的服务器，或者加入已有节点。另一台设备登录同一 AIbert 账号，填写中转地址并使用同一条线路。本机中转默认使用 TCP 47821，仅可通过可达的内网地址或配置好的 HTTPS 入口访问。

服务器部署复用配置好的 SSH 主机，支持带 systemd 的 Linux x86_64 和 arm64，也可运行在云主机上。SSH 登录用户需要 root 或免密 sudo。部署会安装独立的 `aibert-account-relay.service`，监听服务器的 `127.0.0.1:47821`。需要为中转域名设置 HTTPS 反向代理，将 `/api/agent-net/` 的 HTTP 和 WebSocket 请求转发到该监听地址，并允许客户端访问 HTTPS 入口。节点也要能访问登录使用的 AIbert HTTPS 服务器。

升级账号服务器的 Agent-Net 进程以启用 `GET /api/agent-net/account-member`。独立节点用绑定该接口的一次性设备签名向账号服务器核对成员资格。它保存公开的账号与证书资料，定期续租并转发加密的设备通信。登录令牌和账号签发密钥仍由账号服务器管理。共享任务继续使用账号服务自己的线路。

私有桌面包可以在构建时用 `VITE_AIBERT_TERMS_OF_SERVICE_URL`、
`VITE_AIBERT_PRIVACY_POLICY_URL` 和 `VITE_AIBERT_GIFT_CARD_TERMS_URL` 配置组织提供的协议、
隐私政策和礼品卡条款地址。未配置的链接不展示。

### Agent 运行时和插件市场

隔离包在同一发布地址的 `runtimes/` 下读取 Claude Code、Codex 和 Pi 的清单。「关于」页使用桌面端现有的校验与安装流程。运行时版本取各 Agent 的 `tools/*/latest.json`，Codex 使用 `codex-package` 的完整制品。发布时沿用上游校验记录，并在所有制品就绪后替换清单。旧制品仍保留，Pi 的恢复操作优先选择上一版已发布制品。

```bash
node scripts/aibert-dev/publish-agent-runtimes.mjs darwin-arm64
```

AIbert 后台按桌面客户端已有的插件协议实现目录、详情和下载，桌面端使用当前登录的服务器。引入外部插件时保留服务名称、作者和许可证。生产私有部署可将 `AIBERTAI_PLUGIN_MARKET_DIR` 指向管理员维护的目录，并配置相同 HTTPS 地址的 `AIBERTAI_PUBLIC_URL`。本机启动脚本预建隔离目录。管理员可在后台「资源管理 → 插件市场」上传并预览插件包，确认后发布。后端从包中读取发布信息，原样存储包文件。更新沿用原资源 ID 和上架状态。

已审批的制品也可以通过命令行发布，更新时提供原资源 ID。

```bash
node --import tsx scripts/aibert-dev/publish-plugin.mjs <plugin.aibert> <plugin-id>
```

资源 ID 由 `c` 加 24 位小写字母或数字组成。隔离外发布时，命令与后台使用同一个 `AIBERTAI_PLUGIN_MARKET_DIR`。目录向登录成员展示已上架且获授权的企业插件，桌面端从同一批插件读取推荐。发布时从插件包提取清单声明的图标，同源下载地址五分钟内有效。安装沿用客户端现有的包哈希校验和权限确认。

管理员在插件市场卡片的「授权范围」可选择全公司或现有部门。上级部门的授权覆盖当前下级部门成员。已有条目默认为全公司，新版本沿用现有授权。目录、推荐、详情、凭证及部门插件下载请求均按当前目录与成员关系判断。授权改动影响后续获取，已经交付到设备的副本继续按原安装审批运行。安装部门插件的客户端需要支持带登录凭据的同源下载。

历史发布的插件可以用目录中原有的 `<sha256>.cindy` 兼容制品与原资源 ID 重新执行发布命令，补齐图标。重复发布相同制品保留版本、发布时间、包字节和上架状态。

从原版市场导入时，按原版客户端版本读取完整目录和已发布的归档，核对文件大小及 SHA-256 后再上架。私有目录统一显示「企业」，原有来源分类、作者、发布时间和推荐顺序保存在导入记录中。成员自己创建或导入的插件显示「个人」。发布范围由后台管理员权限控制，运行权限由客户端在安装时确认。插件包随部署目录保管。

#### Antigravity 执行引擎

桌面端通过 **Antigravity 执行引擎** 插件接入 Antigravity。管理台「插件市场」支持上传 `.aibert` 文件。也可以在桌面「插件 → 添加插件 → 从文件安装」导入，并确认申请的权限。

在插件设置中检测或安装 Google 的 `agy`，再到「设置 → 模型供应商 → Antigravity 执行引擎」连接 Google 账号。引擎可用后，在新任务的模型选择器中选择 **Antigravity 执行引擎**。[Google CLI 文档](https://antigravity.google/docs/cli/acp/)

使用市场已上架的 0.7.12 原包生成品牌升级包。打包脚本核对原包哈希，沿用现有插件和引擎标识。

```sh
node --import tsx scripts/aibert-dev/package-antigravity.mjs <market-release-0.7.12> <output.aibert>
```

AIbert 的插件市场读取当前登录的服务器。需要在团队内分发时，管理员可以沿用本节的上传与审核流程。若从上游源码重新打包，保留插件 ID、作者以及仓库根目录的 `LICENSE`、`NOTICE` 和商标说明，并用客户端校验安装包。

### 企业技能、MCP 与共享

桌面「插件 → 技能」读取当前登录服务器中该成员可用的技能。管理员在后台上传与授权，客户端校验包大小和 SHA-256 后，复用本地技能安装和回滚流程。技能正文可在目录详情预览，安装包保留完整文件和许可证。

当前私有版的「设置 → 工具」支持用户添加自己的 MCP 服务。平台托管连接器的管理接口、目录和代理已下线，知识库仍由独立的 `/mcp/kb` 提供 MCP 工具。

后台「任务历史」的会话详情可管理跨组共享授权。授权仅适用于选定任务及成员。同组成员加入时由 AIbert 后台确认，跨组成员需要该任务的管理员授权。宿主签发共享传输许可或执行访客请求前，通过 `POST /api/v1/sessions/{id}/shared-task-access` 核验当前成员权限。此接口要求请求经过任务原宿主的设备绑定，远程访问已撤销的设备无法通过。

隔离启动脚本会在同一台服务器运行 Agent-Net 中转，监听 `127.0.0.1:18483`。Go 后台通过相同的 AIbert 登录地址代理 `/api/agent-net/`，并为已绑定设备签发一分钟有效的共享身份凭据。节点注册、邀请、企业权限和加密连接使用这套部署。共享进程和 Go 后台使用各自的签发密钥。桌面使用登录服务器地址且不回退旧云中转，不查询外部 STUN。

部署到内网服务器时使用该部署自己的 HTTPS 地址。通过 `AIBERTAI_SHARED_RELAY_URL` 将 Go 后台指向同机中转，并在两个进程设置同一个独立的 `AIBERTAI_SHARED_RELAY_KEY`。保存中转状态目录及 Go 后台运行时目录，防止重启后丢失已登记的信任关系。标准 Compose 部署自动启动中转并生成密钥，以上变量适用于手工部署。

### 管理台与桌面入口核对

| 管理台功能 | 当前消费方与处理 |
| --- | --- |
| 模型、技能和工具 | 桌面使用模型目录、企业技能目录与用户自定义的 MCP。 |
| 知识库 | 后台管理索引和查询，可通过授权的 MCP 调用。桌面没有独立的知识库管理页。 |
| 专家与规则 | 删除管理台、服务端和员工端源码里的功能实现，保留历史记录。配置导入继续支持技能和 MCP。 |
| DSH 全局插件 | 删除管理页、静态清单和生成脚本。 |
| 云电脑 | 删除实例管理、宿主调度和环境计费写入。历史记录和账单仍可保留。 |
| 使用记录、数据分析和计费 | 保留已接入的任务上报、设备在线、网关计费和审计。使用自带模型绕过网关时，模型账单仍由原供应商管理。 |
| 成员、认证、反馈和下载 | 属于私有部署的运营入口，分别支撑企业权限、桌面登录、反馈和安装分发。 |

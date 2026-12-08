# AIbert 私有版源码交付品牌清单

客户使用 AIbert 文档、构建入口和命令。私有服务地址由各自部署提供。已有插件、历史数据和设备连接仍由相应的兼容读取逻辑处理。

## 展示名和品牌资源

- 桌面和手机的产品展示名来自[共享品牌常量](../packages/maker-shared/src/branding.ts)。语言包在产品文案中使用 `{{appName}}`，系统启动提示和原生窗口标题在宿主侧读取品牌名。桌面的认证状态、伙伴权限、远程协作和模型计费提示也使用同一品牌名。
- 群聊按成员身份显示内置 AIbert，沿用已有成员 ID、消息内容和头像标识。旧称的群助手点名仍能识别，用户创建的伙伴保留自己的名称。
- 默认伙伴在 Agent 工具和桌面工具详情中使用 `albert-default`。工具将该 ID 映射到同一条已有伙伴记录，历史工具详情也更新 ID 的展示。参见 [工具路由](../packages/lizi-mcps/src/lizi_xdtHelperToolRegistry.ts) 和 [历史详情](../apps/desktop/src/renderer/components/chat/AgentActionRow.tsx)。
- 手机的默认图标和设置预览使用同一份 [AIbert 图标](../apps/mobile/assets/albert-app-icon.png)。预览按[应用图标生成流程](../packages/maker-shared/app-icons/README.md)更新。
- Web 管理端使用 AIbert 默认品牌，部署管理员仍可在后台设置 Logo 和名称。参见[企业平台说明](../aibert-platform/README.md#品牌与发布)。

## 私有部署

- 桌面客户端在登录时选择私有服务器，安装包排除云实例登录窗口和它的 preload。独立 Host 使用 `aibert-host` 和 `aibert-host-login`，通过 `AIBERT_HOST_ENDPOINT_DIR` 指定部署方维护的端点目录。仓内区域清单默认关闭可选端点。详情见[客户端端点清单](../config/README.md)。
- 移动端如需读取部署方维护的区域清单，构建时设置 `AIBERT_MOBILE_ENDPOINT_DIR`。依赖 CDN 的移动发布可设置 `AIBERT_MOBILE_REQUIRE_ENDPOINT_CDN=1`，在打包前校验主区域。
- 桌面条款和隐私链接从 `VITE_AIBERT_TERMS_OF_SERVICE_URL`、`VITE_AIBERT_PRIVACY_POLICY_URL` 读取。移动端构建时对应 `EXPO_PUBLIC_AIBERT_TERMS_OF_SERVICE_URL`、`EXPO_PUBLIC_AIBERT_PRIVACY_POLICY_URL`。链接由部署方填写。
- Android 若启用原生远程凭据目录，构建时按需提供 `AIBERT_NATIVE_CREDENTIAL_DIRECTORY_CN_URL` 和 `AIBERT_NATIVE_CREDENTIAL_DIRECTORY_GLOBAL_URL`，各自填写对应区域的 HTTPS 源。未配置的区域不连接凭据目录。

## 源码检查

在仓库根目录运行以下检查。全仓检查扫描 Git 跟踪文件及未被忽略的新文件，也核对二进制文件名和已知的退役头像。

```sh
pnpm check:brand-terminology
pnpm check:brand-source
mkdir -p artifacts
node scripts/check-source-brand.mjs --json > artifacts/source-brand-audit.json
```

JSON 报告列出旧名命中的文件与行号。扫描覆盖桌面和手机语言包，也检查维护中的 Markdown 文档，包括链接地址、行内代码和围栏代码块中的旧服务端仓库及启动配置。企业群的操作入口为[本仓的私有部署联调](dev-rules/chat-server-local-test.md#两个隔离账号联调)。保留依据以本清单为准。扫描范围是工作树中的源码，Git 历史和已忽略的本地环境或构建产物有各自的交付范围。

## 兼容标识

| 保留标识 | 保留依据 | 实现入口 |
| --- | --- | --- |
| `.cindy`、`application/x-xd-cindy` | 旧插件包的导入和系统文件关联。新包使用 `.aibert`。 | [文件格式](../apps/desktop/src/shared/fileTypes.ts) |
| `minCindyVersion`、现有插件 manifest 的 `cindy` 能力字段、插件消息的 `cindy.*` 与 `cindy/…` | 已发布插件和跨设备插件宿主的版本协商、授权和消息格式。 | [插件协议](../packages/plugin-protocol/src/manifest.ts) · [兼容规则](dev-rules/plugin-security-and-authoring.md) |
| `cindy-ui`、`window.cindy`、`cindy-github`、`cindy-gitlab`、`cindy-notion` 等已发布插件依赖 ID | 已装插件和 Agent 包仍按这些 ID 调用组件、能力及已批准的依赖。 | [插件兼容规则](dev-rules/plugin-security-and-authoring.md) · [随包 Agent](../apps/desktop/resources/bot-packages/) |
| `cindy://`、`cindy-media://`、`cindy-ghost://` | 本地数据及旧任务中已保存的地址。继续解析这些标识可以保留已有附件、头像、插件内容和会话链接。 | [桌面](../apps/desktop/src/main) · [共享协议](../packages/maker-shared/src) |
| 历史邀请链接的 `app=cindy` 等应用标记 | 旧链接继续使用原有深链接路由，邀请页面统一显示 AIbert。 | [任务邀请](../packages/device-link-sharing/src/publicTaskPage.ts) · [供应商邀请](../packages/device-link-sharing/src/publicProviderPage.ts) |
| `.cindy/`、`.cindy-worktrees/`、`.cindy-memory-migration-v1.json` | 定位旧安装留下的项目设置、工作树和记忆迁移回执。伙伴项目的新设置和记忆使用 `.aibert/`。 | [项目迁移](../apps/desktop/src/main/utils/legacyXdmakerMigration.ts) · [工作树路径](../packages/maker-shared/src/worktreePaths.ts) |
| `cindy-host`、`cindy-host-login` | 存量自动化和运维脚本的旧命令入口。交付文档使用 `aibert-host`、`aibert-host-login`。 | [Host 命令入口](../apps/host/package.json) |
| `CINDY_HOST_*`、`cindy-<owner>.db`、`cindy-host-runtime-<owner>.lock.db`、凭据存储的 `Cindy` 应用名 | 读取旧配置和已有账户数据库，与仍在运行的 Host 使用相同的互斥锁，定位旧版写入的系统凭据。新配置优先读取 `AIBERT_HOST_*`，新建数据库使用 `aibert-<owner>.db`。 | [运行环境](../apps/host/src/operator-env.mjs) · [数据目录](../apps/host/src/profile-path.mjs) · [运行锁](../apps/host/src/runtime-lock.ts) · [凭据存储](../apps/host/src/credentials/) |
| `EXPO_PUBLIC_CINDY_*` 已有的登录、诊断配置别名，及移动发布自动化使用的旧环境变量 | 兼容存量打包机的输入和发布流程。登录、Google、微信及诊断配置可以使用 `EXPO_PUBLIC_AIBERT_*`。 | [移动配置示例](../apps/mobile/.env.example) · [配置读取](../apps/mobile/src/config/env.ts) |
| `CINDY_XAI_ACCESS_TOKEN` | 旧部署的环境变量别名。模型目录工具优先读取 `AIBERT_XAI_ACCESS_TOKEN`，目录基准通过 `--catalog FILE` 显式提供。 | [模型目录工具](../tools/model-catalog/sync-xai.mts) |
| `x-cindy-*` 请求头、`cindy-host` 状态响应值、`cindySkillHubApiBaseUrl` 等既有字段 | 客户端、运行网关和 Host 使用的接口约定。私有地址由部署方填写。 | [跨端兼容规则](dev-rules/protocol-compatibility.md) · [端点格式](../packages/maker-shared/src/clientEndpointSchema.ts) |
| 群聊消息卡片 `cindy.membership`、`cindy.quote`、`cindy.work-record` | 协议中的卡片命名空间用于读取服务器历史和既有客户端回写。保留标识可以继续渲染入群提示、引用、任务定位。 | [桌面群聊投影](../apps/desktop/src/main/maker-ipc/chatServerGroupCore.ts) · [协议类型](../packages/maker-shared/src/botGroupChat.ts) · [任务定位卡](../packages/maker-shared/src/botGroupProcess.ts) |
| `chat-server-dev.json` 中 `auth` 字段的 `cindy` 枚举值 | 旧的独立群聊联调配置。桌面仅在未打包、启用隔离配置且地址为指定回环地址时读取。企业私有群聊使用账号绑定的后台地址。 | [桌面群聊端点选择](../apps/desktop/src/main/maker-ipc/chatServer.ts) |
| 浏览器调试协议的 `Cindy.begin` 等消息、`cindy.remote.identity.*` 钥匙串标识、`cindy.remote-desktop.offer.v1` | 已发布浏览器运行时的消息名、既有远程设备密钥和经过签名的协议标识固定。 | [浏览器运行时](../packages/browser-control-runtime/) · [远程凭据](../packages/remote-credentials-native/) · [跨端兼容规则](dev-rules/protocol-compatibility.md) |
| `com.xd.cindy*` 应用 ID、旧资料目录及更新器名称 | 保持已发布构建的安装身份、旧进程识别和存量更新链路。私有构建以 AIbert 身份分发。 | [身份配置](../packages/maker-shared/src/brandIdentity.ts) · [桌面更新器](dev-rules/desktop-updater.md) |
| `cindy-linux-v1`、`.cindy-user-install`、旧可执行文件与 DEB 路径 | 旧 Linux 托管安装脚本用这些值校验已安装的产品和升级包。私有版 `.deb` 沿用各自的发行流程。 | [旧 Linux 安装兼容](linux.md) |
| 已发布陪伴 Agent 包的版本和校验值 | 已发布版本及安装回执与哈希关联。新版包使用新的版本和校验值交付。 | [伴侣市场版本规则](product-rules/bot-market-native.md) · [包目录](../apps/desktop/resources/bot-packages/) |

## 历史与来源记录

数据库迁移、锁文件、旧版本测试、历史材料、上游源码来源链接和现有的内部实现符号也可能命中。报告记录文件与行号，便于复现旧版本行为和核对来源。若源码交付包含 `.git`，客户也能查阅保留下来的原始提交与作者记录。

关闭的 AIbert Make 功能保留历史来源识别及旧工作区的读取代码。其默认开关由 [功能入口](../packages/maker-shared/src/aibertMakeFeature.ts) 定义。

## 许可署名

| 路径 | 保留内容 |
| --- | --- |
| [LICENSE](../LICENSE) · [NOTICE](../NOTICE) | 仓库许可证、原项目名称及 XD Inc. 版权署名。 |
| [第三方许可与署名](legal/notices/) | 第三方许可证、版权声明与软件物料清单。 |
| [移动模块 Podspec](../apps/mobile/modules/) | 原作者与许可证字段。模块的源码地址使用 AIbert 仓库。 |

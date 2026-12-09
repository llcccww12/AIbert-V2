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

本仓与企业后端（`aibert-platform/AIbertCode`）已同步完成单品牌彻底切换：插件包后缀（`.aibert`）、插件清单与运行时 SDK（`aibert.json`、`minAIbertVersion`、`aibert` 能力声明、`window.aibert` / `window.aibertUI` / `window.aibertMobile`、`aibert-ui`）、本地协议（`aibert-media://`、`aibert-ghost://`、`aibert-remote-media://`、`aibert-mcp-app://`）、定时脚本协议（`aibert-script/1` / `AIBERT_PRECHECK_OK`）、群聊卡片命名空间（`aibert.quote`、`aibert.work-record`、`aibert.membership`）、请求头（`x-aibert-*`）、Agent-Net 加密域（`aibert-agent-net/*`）以及 Windows 远程桌面宿主二进制（`aibert-windows-desktop-host`）均已统一为 AIbert，并由 [源码品牌检查](../scripts/check-source-brand.mjs) 永久锁定防回流。

仍按来源与合规要求保留的内容仅限下方两类：

| 保留项 | 保留依据 | 实现入口 |
| --- | --- | --- |
| 历史数据库迁移 SQL、锁文件与历史审计归档 | 已冻结的迁移记录和外部依赖锁文件不可改写历史字节。 | [迁移目录](../apps/desktop/drizzle/) · [历史文档](archive/) |
| 开源许可署名与上游来源引用 | 仓库许可证与第三方合规声明保留原作者版权信息。 | [LICENSE](../LICENSE) · [NOTICE](../NOTICE) · [第三方许可](legal/notices/) |

## 历史与来源记录

数据库迁移、锁文件、旧版本测试、历史材料、上游源码来源链接和现有的内部实现符号也可能命中。报告记录文件与行号，便于复现旧版本行为和核对来源。若源码交付包含 `.git`，客户也能查阅保留下来的原始提交与作者记录。

关闭的 AIbert Make 功能保留历史来源识别及旧工作区的读取代码。其默认开关由 [功能入口](../packages/maker-shared/src/aibertMakeFeature.ts) 定义。

## 许可署名

| 路径 | 保留内容 |
| --- | --- |
| [LICENSE](../LICENSE) · [NOTICE](../NOTICE) | 仓库许可证、原项目名称及 XD Inc. 版权署名。 |
| [第三方许可与署名](legal/notices/) | 第三方许可证、版权声明与软件物料清单。 |
| [移动模块 Podspec](../apps/mobile/modules/) | 原作者与许可证字段。模块的源码地址使用 AIbert 仓库。 |

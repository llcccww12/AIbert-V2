# AIbert 本地联调

AIbertAI 源码快照来自 `AI平台桌面端-20261122` 的 `d9d4445`，放在本工作区的 `aibert-platform/` 下。后台启动使用新建的本地数据库和对象存储。数据、生成的管理员密码和日志保存在 `${TMPDIR:-/tmp}/cindy-aibert-platform-dev/`。

## 启动

开发机需要 Go、PostgreSQL（带 pgvector）、RustFS 和 migrate。启动脚本优先用 PATH 上的 RustFS 和 migrate，也可用环境变量 `AIBERT_DEV_RUSTFS`、`AIBERT_DEV_MIGRATE` 指定路径。在本机已把这两个可执行文件放进测试状态目录的 `bin/`。

首次拉取后，在 `aibert-platform/AIbertCode/aibertai/admin` 执行 `pnpm install --frozen-lockfile`。Cindy 的依赖按仓库开发文档安装。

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

- 管理后台地址为 <http://cindy-aibert.localhost:15183/console/statistics/models>。这个本地域名使浏览器登录状态与其他 localhost 服务隔离。测试邮箱为 `admin@cindy-aibert.test`，密码在测试状态目录的 `secrets` 文件的 `admin_password` 项。
- 完成下方的邮件设置后，在桌面登录页的「服务器地址」填写 `http://cindy-aibert.localhost:15183`，点击「使用邮箱验证码登录」，在浏览器完成验证和授权。在新建任务的模型选择器中选「AIbert local fixture」并发送测试消息。回复为 `AIBERT-E2E-OK`。
- 「客户端统计」会出现 AIbert Desktop 的登记记录。「模型统计」应新增 1 次调用、17 个输入 token、8 个输出 token。也可用 `node scripts/aibert-dev/admin-fixture.mjs --usage` 查看用量统计。

## 邮箱验证码联调

隔离后台启动后，在独立终端运行 `node scripts/aibert-dev/email-fixture.mjs`，再运行：

```bash
node scripts/aibert-dev/admin-fixture.mjs --email-login desktop-otp@cindy-aibert.test
```

从桌面端打开浏览器登录，用该测试邮箱请求验证码。测试 SMTP 只监听本机，收件域名为 `cindy-aibert.test`。验证码文件保存在 `${TMPDIR:-/tmp}/cindy-aibert-platform-dev/email-capture/desktop-otp@cindy-aibert.test`，只允许当前用户读取。验证码一次有效，请在隔离后台的登录页输入。

使用实际邮箱时，在该环境的管理后台打开「其他设置」，在「邮件设置」填写发件地址和 SMTP 参数，再在「登录方式」启用邮箱验证码。是否允许新用户通过验证码自动注册可在同一栏配置。

私有化部署时，在登录页填写与后台 `PUBLIC_URL`（直接运行 Go 服务时为 `AIBERTAI_PUBLIC_URL`）一致的完整根地址，保留必要端口。地址支持 HTTPS，回环和私网 IPv4 也支持 HTTP。桌面授权、设备登记和模型调用使用同一服务器。首次授权会把本地工作台绑定到该服务器和账号；再次登录沿用该地址。应用内更新源由打包配置管理，见下方说明。

## 联调范围

桌面启动脚本使用独立的 `AIbertGlobal-dev2-aibert-mvp` 数据目录和 `AIbertDev` 钥匙串身份。任务链接使用 `aibert://`，未打包的 Electron 开发实例在应用内处理这些链接。外观设置提供 AIbert 默认主题、四款 Dock 图标和五张新壁纸。浏览器授权使用 OAuth PKCE，桌面端把模型密钥写入该实例的凭证存储。工作台沿用本地会话模式。密钥有效期由后台决定，过期后可从侧栏用户菜单返回登录页重新授权。

上游模型响应来自本机固定夹具，网关鉴权、流式转发和用量记录走真实 AIbert 后端代码。请在此联调实例选用「AIbert local fixture」模型。客户端登记包含平台、版本等基础信息。登录并授予设备验证与会话上报权限后，在「客户端分析」可查看在线状态，在「任务历史」可查看任务编号、时间和结果。旧会话需重新登录授权一次。刷新后台客户端列表可核对上线或离线。

任务上报遵循已绑定后台的「会话上报」设置。这条上报链路只发送设备和任务标识、轮次时间及结果。设备使用只验证身份和维持心跳的连接，退出客户端或登出后断开。未上报成功的任务状态会在重连后补报。

桌面端「更多 → 问题反馈」和聊天栏的 `/issue` 都打开同一份表单。提交后可在隔离后台「其他设置 → 用户反馈」核对分类、内容、评分和用户主动选取的截图。表单使用已绑定的服务器地址，登录授权保存在平台安全存储中。旧版登录未保留该授权，升级后首次使用反馈时需重新登录。

## 桌面安装包与更新

在 Windows 构建机上，使用以下命令生成 AIbert 本地测试安装包。

```powershell
$env:VITE_ALBERT_BRAND = '1'
pnpm --filter desktop release:package -- --platform win32 --region global
```

归集目录为 `apps/desktop/release/artifacts/aibert/<地区>/<版本>/<平台与架构>/`。Windows 安装后的主程序是 `AIbert.exe`，随包提供 `aibert-updater.exe`。Windows 安装版首次启动注册 `aibert://`，macOS 在 Info.plist 声明协议，Linux `.deb` 在桌面入口声明协议。

无版本包用于手动安装测试。有版本的 Windows 和 macOS AIbert 包通过构建时的 `AIBERT_UPDATE_BASE_URL` 使用自己的 HTTPS 更新源，更新清单和 `aibert-*-hotfix.zip` 应放在该地址下。更新源未配置时应用内热更新停用。发布前在目标系统验证新装、深链唤起、旧 AIbert 版本升级及失败回滚。回滚包使用上一版 AIbert 构建。安装目录、深链和更新流程的约束见 [更新器规则](../../docs/dev-rules/cindy-updater.md)。

本地更新源为 `http://127.0.0.1:15183/api/public/v1/desktop-releases`。本机 macOS 联调包使用 `dev` 构建区域及非零版本号，设置 `VITE_ALBERT_BRAND=1`、`AIBERT_DESKTOP_ISOLATED_RELEASE=1`，并将 `AIBERT_UPDATE_BASE_URL` 指向这个回环地址。源码开发版 `0.0.0` 点击火苗会打开最新已发布版本的更新说明，尚未发布时提示「暂无更新公告」。安装验收使用有版本的隔离包。

启动隔离后台后，从仓库根目录发布已有的 AIbert 更新包。第二个参数为可选的更新说明 JSON，版本号须和包一致。

```bash
node scripts/aibert-dev/publish-desktop-release.mjs <build-info.json> [更新说明.json]
```

发布脚本核对 ZIP 的长度和 SHA-256，将包写入隔离后台的 `desktop-releases` 目录，最后写入该平台的清单。同版本包的字节须保持一致。新清单只能向前发布。

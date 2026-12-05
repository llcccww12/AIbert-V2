# AIbert

AIbert 品牌下的企业 AI 办公平台，包含桌面员工端与 Web 管理后台。管理后台负责团队成员、模型、知识库、配额及使用记录。

## 目录

| 路径 | 用途 |
| --- | --- |
| `AIbertCode/aibertai/admin/` | React、TypeScript 和 Vite 管理后台，包含公开首页和桌面端的浏览器授权页 |
| `AIbertCode/aibertai/backend/` | Go API、身份验证、资源与模型服务、数据库迁移和接口定义 |
| `AIbertCode/aibertai/engine/` | 可单独部署的远程执行引擎源码 |
| `AIbertCode/aibertai/design/` | 架构、业务设计和实施记录 |
| `AIbertCode/.local-dev/` | 本地后台环境配置、服务二进制、PostgreSQL 数据、对象存储数据和日志 |

`AIbertCode/aibertai/` 是当前后台源码目录，Go 后端模块为 `aibertai.local/backend`。当前桌面客户端源码位于[仓库的 Desktop 模块](../apps/desktop/)。

GitHub 仓库包含当前后端、管理端及其品牌资源。本机数据库、配置、登录资料、已安装依赖和生成的 macOS 应用由本地环境提供。开发环境和本地数据位置由下方启动指南统一维护。

## 架构

```text
AIbert 桌面客户端
  └─ 登录与业务 API ──┐
                      ├─ Vite 入口 / 管理后台  127.0.0.1:5173
管理员浏览器 ──────────┘          │
                            Go API  127.0.0.1:8080
                              ├─ PostgreSQL  127.0.0.1:55432
                              ├─ RustFS      127.0.0.1:59000
                              └─ 管理后台配置的模型服务
```

桌面登录经浏览器授权后回到本机运行时。员工端反馈通过 Go API 保存，管理员在 [用户反馈](http://127.0.0.1:5173/console/settings/feedback) 查看。后端开发时可查看 `AIbertCode/aibertai/backend/api/` 的 OpenAPI 定义。

## 本机开发

按[管理平台启动指南](AIbertCode/aibertai/README.md#本机开发)启动 PostgreSQL、RustFS、Go 后端和 Vite。管理员可在后台配置并授权技能、MCP 连接器和模型。

当前桌面客户端的启动、企业 SSO 联调和验证见 [Desktop 开发指南](../docs/dev-rules/desktop-development.md)。

## 服务器部署

新服务器使用仓库的 [Docker Compose 部署入口](AIbertCode/aibertai/README.md#内网服务器部署)。部署文档包含数据库迁移、桌面 WebSocket 代理、设计资源缓存和迁移已有数据所需的配置。

## 文档入口

- [Desktop 开发与验证](../docs/dev-rules/desktop-development.md)
- [管理平台启动与业务配置](AIbertCode/aibertai/README.md)
- [管理后台开发和验证](AIbertCode/aibertai/admin/README.md)
- [接口契约](AIbertCode/aibertai/backend/api/README.md)

`design/` 保存专题设计及实施记录。实际操作以这些入口和当前接口定义为准。

## 品牌与发布

- 员工端与管理后台的默认产品显示名为 **AIbert**。管理员可以为部署设置自定义品牌。
- 管理后台从 `/api/auth/v1/branding` 读取当前品牌配置。
- 官网是 [世纪艾伯特官网](https://www.century-albert.com/)。员工端支持区使用项目中的微信二维码及电话 **0592-2626666**。
- 发布签名安装包后，在 [管理后台下载清单](AIbertCode/aibertai/admin/public/downloads.json) 中填写下载信息。桌面更新链路见 [Desktop 更新说明](../docs/dev-rules/desktop-updater.md)。
- OAuth 客户端 ID、协议名和数据库中的历史身份值仍用于兼容现有数据。
- `backend.env`、数据库、对象存储、桌面用户资料和日志仅用于本机开发。

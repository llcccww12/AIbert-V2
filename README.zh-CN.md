# AIbert

[English](README.md) · 简体中文

AIbert 是可接入自有后台的 AI 工作台。你可以在桌面端运行 Claude Code、Codex 或 Pi，按任务切换模型供应商、管理插件和技能，并通过远程连接继续处理任务。

## 项目目录

| 路径 | 内容 |
| --- | --- |
| [桌面端](apps/desktop) | Electron 客户端、个人构建和更新器 |
| [移动端](apps/mobile) | Expo 和 React Native 客户端 |
| [Headless](apps/aibert-headless) | 无界面 CLI、运行配置和评估入口 |
| [共享包](packages) | Agent、设备连接、协议和模型供应商 |
| [后台](aibert-platform/AIbertCode/aibertai/backend) | 账号授权、插件市场、中转和客户端更新 |
| [部署](deploy) | Linux 桌面运行环境和相关服务 |

## 本地联调

使用 Node.js 22.13 以上版本、项目指定的 pnpm 11 和 Git LFS。安装依赖后，按本地联调说明启动后台，再用同一个后台地址绑定桌面端。联调说明也列出了更新源和开发打包入口。

[本地联调说明](scripts/aibert-dev/README.md)

## 许可和上游

AIbert 基于 Cindy 开源项目开发。上游许可证、版权和第三方署名见仓库随附文件。

[LICENSE](LICENSE) · [NOTICE](NOTICE) · [上游 Cindy](https://github.com/makecindy/cindy)

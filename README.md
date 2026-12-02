# AIbert

English · [简体中文](README.zh-CN.md)

AIbert is an AI workspace that connects to your own backend. Use Claude Code, Codex, or Pi on desktop, choose a model provider per task, manage plugins and skills, and continue work over a remote connection.

## Repository layout

| Path | Contents |
| --- | --- |
| [Desktop](apps/desktop) | Electron client, personal builds, and updater |
| [Mobile](apps/mobile) | Expo and React Native client |
| [Headless](apps/aibert-headless) | Command-line client, runtime profiles, and evaluation |
| [Shared packages](packages) | Agents, device connections, protocols, and model providers |
| [Backend](aibert-platform/AIbertCode/aibertai/backend) | Account authorization, plugin marketplace, relay, and client updates |
| [Deployment](deploy) | Linux desktop runtime and related services |

## Local development

Use Node.js 22.13 or later, the pnpm 11 version specified in the repository, and Git LFS. Install the workspace dependencies, start the backend, then connect the desktop client to the same backend address. The local development guide covers the update feed and development packaging.

[Local development guide](scripts/aibert-dev/README.md)

## License and upstream

AIbert builds on the open-source Cindy project. See the accompanying license and notice for upstream copyright and third-party attribution.

[LICENSE](LICENSE) · [NOTICE](NOTICE) · [Upstream Cindy](https://github.com/makecindy/cindy)

# 客户端端点清单

Desktop 与 Mobile 共用端点清单格式。仓内 CN 和 Global 模板只声明 schema 版本，默认关闭未配置的服务。AIbert 私有 Desktop 在登录时使用用户选择的私有服务器，由服务端提供账号、企业目录与插件。独立 Host 通过 `AIBERT_HOST_ENDPOINT_DIR` 选择包含 `endpoint.json` 和 `endpoint.global.json` 的目录，构建和运行均支持该设置。真实服务 URL 由部署方提供。

| 环境 | 源文件 | 默认开发启动 | 线上清单 |
| --- | --- | --- | --- |
| dev | `config/endpoint.dev.json`（本地文件，不入本仓 Git） | `pnpm restart:desktop:remote --region=dev` | 该文件中 `cdnBaseUrl` 下的 `endpoint.json` |
| cn | `config/endpoint.json` | `pnpm restart:desktop:remote --region=cn` | 该文件中 `cdnBaseUrl` 下的 `endpoint.json` |
| global | `config/endpoint.global.json` | `pnpm restart:desktop:remote --region=global` | 该文件中 `cdnBaseUrl` 下的 `endpoint.json` |

使用共享端点清单的开发构建读取所选环境的本地文件，支持通过 `--endpoints-file` 指定。启用 CDN 分发时应提供 HTTPS `cdnBaseUrl`，开发启动可添加 `--endpoints-cdn` 验证线上链路。线上清单是完整快照。漏掉可选字段时对应能力会关闭。

Mobile 的本地构建可使用空端点模板。需要配置服务或发布时，通过 `AIBERT_MOBILE_ENDPOINT_DIR` 选择部署清单目录，目录内沿用上表中的区域文件名。需要构建时强制验证主区域的 HTTPS CDN 地址，可以设置 `AIBERT_MOBILE_REQUIRE_ENDPOINT_CDN=1`。未配置对端区域时只使用当前区域。

## dev 的两种用途

- 联调已部署的开发服务：从构建／发布仓维护的 `endpoint.dev.json` 同步到本地。本仓不提交该环境的实际清单，构建任务也会从发布仓复制它。
- 启动本机服务：使用 `endpoint.dev.json.example` 的本地端口模板，按实际启动的服务填写。该模板不是远程 dev 的线上配置。

同步时保留当前文件中明确自定义的其它字段，不复制凭据、用户数据或依赖目录。端点清单只包含公开地址；飞书 App Secret 等凭据不放在这里。

## 飞书 / Lark

三个环境都使用 `feishuHookWsUrl` 开放官方渠道入口。地址缺省或为空时，未开启飞书的用户不显示入口；已开启的用户保留卡片并显示地址未配置错误，以便关闭。清空地址后，客户端重启读取新清单会停止该连接。dev 连接开发环境的飞书服务；cn 与 global 共用同一套 SGP 正式服务，两个正式清单中的该字段应相同。

地址非空只开放客户端入口。开关打开后，服务仍按当前账号与组织配置协商可用能力，组织接入和个人关联分别完成。

## 官方 Discord

`discordHookWsUrl` 开放官方 Discord 入口（与个人 Discord bot 无关）。服务寄宿在 telegram-hook-server 的 `/discord` 路径，只在海外部署一套，按各环境实际部署填写 `wss:` 地址。地址缺省或为空时不显示入口；已开启的用户保留卡片并显示地址未配置，以便关闭。服务端开关 `DISCORD_ENABLED` 关闭时 `/discord` 返回 404，客户端只显示连接失败，不影响其它渠道。dev 默认留空（Discord 在中国大陆不可达，联调在可访问 Discord 的本地环境进行）。按服务端文档的顺序，确认服务端 `/healthz` 的 `discordGateway` 为 `ready` 后再发布填好该字段的线上清单。

## 云实例

`cloudInstanceApiBaseUrl` 开放云实例入口，指向云实例服务（CIS，不在本仓）。只在 cn 清单填写，global 清单不填。地址缺省或为空时客户端不启用任何云实例逻辑；入口只对 CIS 准入的账号显示，CIS 不可达时只隐藏入口，不影响启动。不识别该字段的旧客户端会忽略它。发布填好该字段的线上清单前，确认正式地址的 `/client/access` 可达（不带令牌返回 401）。

## 更新与核验

1. 核对目标服务已经部署，更新所属环境的源文件；dev 同时更新发布仓的正本。
2. 用客户端共享 schema 解析清单，并核对区域、协议、服务地址与预期一致。不得把 dev 地址放进正式清单。
3. 发布前重新读取目标环境线上文件，只提交本次涉及的差异，保留并发更新的审核版本等其它字段；保留原文件与 ETag 以便回滚和避免覆盖。
4. 将清单发布到该环境 `cdnBaseUrl` 下的 `endpoint.json`，再通过该公开地址读取核对。CN 与 Global 分别发布；只修改仓库文件不算发布完成。
5. 重启客户端，确认入口与连接状态。客户端已有相应代码时，修改清单无需重新打包。

回滚时只撤回本次涉及的字段；若发布后已有其它变更，不能整份覆盖为旧快照。

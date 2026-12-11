# AIbertAI 管理平台

本目录包含 Go 后端、Vite 管理后台和 Docker Compose 部署文件，随 AIbert 客户端源码一起维护。本机开发由 PostgreSQL、RustFS、Go HTTP 服务和 Vite 分别运行。员工端和浏览器管理台都通过 Vite 的统一入口访问后端。迁到内网服务器时，以目标机器的服务和地址完成部署配置与验收。

## 本机开发

现有开发入口为 [http://127.0.0.1:5173](http://127.0.0.1:5173)，Go 后端监听 `127.0.0.1:8080`。开发数据和配置在上一级的 `.local-dev/`。以下命令均从本目录执行，前台服务各用一个终端。

### 准备配置与依赖服务

已有 `../.local-dev/backend.env` 时继续使用。首次配置可将 [环境变量示例](.env.example) 复制到该位置，填写数据库、对象存储凭据和初始管理员密码。开发环境需要 PostgreSQL 与 `pgvector`、RustFS、`migrate` CLI、Go 和 Node.js/pnpm。下方 RustFS 命令使用本机开发目录中的 RustFS 二进制。

新配置使用 `AIBERTAI_` 前缀。升级时可沿用旧配置文件。新版变量与对应旧变量同时设置时，以新版变量为准。

启动现有开发数据库：

```bash
pg_ctl -D "$PWD/../.local-dev/pgdata" -l "$PWD/../.local-dev/postgres.log" \
  -o '-h 127.0.0.1 -p 55432 -k /tmp' -w start
```

启动现有 RustFS 服务：

```bash
. ../.local-dev/backend.env
export RUSTFS_ACCESS_KEY="$AIBERTAI_S3_ACCESS_KEY"
export RUSTFS_SECRET_KEY="$AIBERTAI_S3_SECRET_KEY"
export RUSTFS_CONSOLE_ENABLE=false
storage_link=$(mktemp -d /tmp/aibertai-rustfs.XXXXXX)
ln -s "$PWD/../.local-dev/rustfs-data" "$storage_link/data"
../.local-dev/bin/rustfs server --address 127.0.0.1:59000 \
  --console-address 127.0.0.1:59001 "$storage_link/data"
```

RustFS 或 PostgreSQL 已运行时，直接使用配置里的现有地址。新数据库及现有数据库升级均执行 [数据库迁移](backend/migrations/README.md)。数据库、对象存储、远程执行身份目录及配置需一并保留。

### 启动后端和管理后台

```bash
. ../.local-dev/backend.env
mkdir -p ../.local-dev/bin
go -C backend build -buildvcs=false -o "$PWD/../.local-dev/bin/aibertai-server" ./cmd/server
../.local-dev/bin/aibertai-server
```

初始管理员只会在空库创建，后续启动沿用已有账号。后端 `/healthz` 用于检查进程是否存活，`/readyz` 检查数据库和对象存储是否可用。

```bash
. ../.local-dev/backend.env
cd admin
pnpm install --frozen-lockfile
pnpm exec vite --host 127.0.0.1 --strictPort --port 5173
```

`AIBERTAI_PUBLIC_URL` 应设置为浏览器和员工端实际访问的根地址。后端使用它生成 OAuth 元数据和回调。桌面端登录使用下文部署说明中的地址。Vite 的代理目标由 `AIBERTAI_DEV_BACKEND_URL` 配置。如需为 API 单独指定目标，可设置 `AIBERTAI_DEV_API_URL`。

## 内网服务器部署

新服务器安装 Docker Engine、Docker Compose v2、Bash 和 OpenSSL 后，从本目录执行。本机联调用回环地址。企业成员跨设备使用时，请把示例地址改成实际访问的 HTTPS 地址，并配置下文的反向代理。共享邀请只接受 HTTPS 或本机回环地址。

```bash
bash deploy/stack.sh init http://127.0.0.1:5173 admin@example.com
bash deploy/stack.sh up
```

`init` 首次生成 `deploy/.env` 和独立密码。管理员初始密码在该文件的 `INITIAL_ADMIN_PASSWORD`，只在空库初始化时生效。已有部署保留该文件，拉取更新后直接执行 `up`。该命令构建管理后台和 Go 后端，启动 PostgreSQL、RustFS，完成数据库迁移，再启动支持设备 WebSocket 的统一入口和同机加密中转。数据库、对象存储、设备签名密钥和共享中转身份各自保存在 Docker 数据卷中。默认只对客户端开放 `5173`。升级迁移失败时，后端保持停止，先检查迁移错误再恢复服务。

外面另有 HTTPS 反向代理时，将 `deploy/.env` 中的 `PUBLIC_URL` 填为外部 HTTPS 地址，按需设置 `LISTEN_HOST=127.0.0.1` 和 `LISTEN_PORT=5173`。外层代理须转发 API 及设备桥接、远程会话的 WebSocket Upgrade。桌面端登录地址、`PUBLIC_URL` 和 OAuth 元数据的 `issuer` 应完全一致。

**发布桌面安装包前检查登录地址。** 在 [albertServerUrl.ts](../../../apps/desktop/src/shared/albertServerUrl.ts)
中把 `DEFAULT_ALBERT_SERVER_URL` 设为实际用于登录的企业地址，再构建 macOS 和 Windows 安装包。
安装后点击「登录」会直接在浏览器打开该企业的授权页。用户通过企业账号密码验证，无需在客户端填写服务器地址。
多个下载域名可以分发同一套安装包。已有成功登录记录的客户端会继续使用已绑定的地址。

部署成功后检查以下入口。若任一服务未启动，可从本目录执行 `docker compose --env-file deploy/.env -f deploy/compose.yaml logs --tail=100`。

- 统一入口的 `/readyz` 返回 HTTP 200，`/.well-known/oauth-authorization-server` 返回正确的 `issuer`。
- 登录管理后台后配置并启用文本模型，授权给桌面账号或所在分组。用桌面端登录，检查「设置 → 模型」并发送一条测试消息。
- `/api/agent-net/info` 通过客户端使用的地址返回 HTTP 200（远程部署使用 HTTPS）。若 `/readyz` 正常而该路由返回 404，检查 Compose 覆盖文件是否清空了 `AIBERTAI_SHARED_RELAY_URL` 或禁用了 `sharing-relay`。后端应通过 `http://127.0.0.1:18483` 联系同一容器网络命名空间内的中转，中转的公开地址应与 `PUBLIC_URL` 一致。
- 在「AI 资源」中打开「插件市场」「企业技能」或「MCP 连接器」。技能上传后为目标成员或分组授权，成员可从客户端企业技能目录下载安装到本机。停用后停止展示和下载，已保存到本机的文件由用户管理。连接器可以设置成员授权、凭证和可用工具，停用或撤权会阻止后续网关请求。
- 将已审核的插件通过 [发布脚本](../../../scripts/aibert-dev/README.md#agent-运行时和插件市场)导入 `deploy/data/plugin-market`。管理台和桌面端按插件 ID 统一显示「企业」和「企业国际」。管理台可按分类筛选，选择「批量管理」后可对筛选结果逐项勾选或全选，再上架、下架或删除。删除会移除市场条目并使旧下载链接失效，已安装实例和安装包文件继续保留。部署方发布客户端安装包时使用 `deploy/data/releases/desktop`。
- 安装包发布后，管理员可在「其他设置 → 桌面版本更新通知」选版本并发布通知。只有该平台的安装包可用、客户端版本更低时才显示提示。用户稍后关闭弹窗后仍可从小火苗打开；撤下通知不影响已发布的安装包。桌面端和后台均需升级到支持此功能的版本。
迁移已有平台前，备份并恢复 PostgreSQL、RustFS、运行时状态目录和部署私密配置。迁移时尽量保留统一域名和端口，以延续原设备身份。桌面端首次使用新地址登录时，会按该地址重新注册设备。首次初始化数据库只能得到一个空团队。若曾使用手工部署的 5173 静态代理，切换到此入口前先为新实例选择独立监听端口，避免和正在运行的服务冲突。保持已有服务运行时，也可优先将代理换成仓库内的 `admin/scripts/serve-admin.mjs`。

### 备份与发布目录清理

数据库和对象存储都在 Docker 数据卷里，重建容器时继续使用原数据卷。`deploy/backup.sh` 用容器自带的 `pg_dump` 导出整库，再把对象存储的数据目录打成一个包，默认留在 `/root/AIbert-backups`，超过 14 天的自动轮换。脚本不写任何口令，恢复时用 `pg_restore` 和展开压缩包即可。

```bash
bash deploy/backup.sh            # 生成一份备份，并清理过期的
bash deploy/backup.sh --list     # 只看现有备份
crontab -l | { cat; echo '20 4 * * * bash /root/AIbert/AIbertCode/aibertai/deploy/backup.sh >> /root/AIbert-backups/backup.log 2>&1'; } | crontab -
```

备份和数据在同一块盘上，只防误删和升级失败，不防磁盘损坏。有条件时把 `BACKUP_DIR` 指到另一台机器挂载的目录上。

发布目录里的 `stage-*` 是打包时的中间目录，发布完成后就没有用了，一个版本会占到 1 GiB。`deploy/prune-releases.sh` 默认只列出将要删除的内容，加 `--apply` 才真的删，安装包只保留最近三个版本。

```bash
bash deploy/prune-releases.sh            # 先看会删什么
bash deploy/prune-releases.sh --apply    # 确认后执行
```

### 升级默认资源桶

新配置默认使用 `aibertai-resources`。Compose 的 `stack.sh up` 会在后端停服期间迁移旧默认桶。自定义桶保持原配置。手工运行后端时，先停止所有使用这两个桶的后端进程，保持 RustFS 运行，使用已配置 S3 环境变量的新版服务执行：

```bash
aibertai-server migrate-resource-bucket
```

命令保留旧桶，按原对象键复制到新桶，相同对象复用，遇到同名异内容时保留两份并报错。复制完成后，取消显式的旧桶配置或设置 `AIBERTAI_S3_BUCKET=aibertai-resources`，再启动后端。对象存储凭据须能列出、读取和写入相应的桶。

回滚时同样先停服，执行 `aibertai-server migrate-resource-bucket --rollback`，成功后设置 `AIBERTAI_S3_BUCKET=monkeyai-resources` 再启动。回滚会把新版新增对象同步到旧桶。若同一键的两个对象已各自更新，先确认应保留哪个版本再重试。Compose 可用 `docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps backend migrate-resource-bucket --rollback`，并把桶配置写入 `deploy/.env`。数据库里的资源引用保持原对象键。

### 部署设计案例缓存

在服务器上准备完整的设计缓存目录，将已验收缓存中的 `catalog.json` 和 `assets/` 一起复制过去。也可以在服务器上使用[设计资源同步工具](design/design-resource-import.md#私有后端缓存)，从部署方选定的资源目录生成缓存。

若用上面的 Docker Compose 部署，把缓存放在 `deploy/data/design-cache/`，在 `deploy/.env` 加入 `DESIGN_PUBLIC_CACHE_DIR=/data/design-cache`，再执行 `bash deploy/stack.sh up`。若沿用手工启动，在服务器的 `backend.env` 中加入下面的配置，把路径换成服务器上的实际绝对路径。Go 后端的运行用户须能读取该目录和文件。

```bash
export AIBERTAI_DESIGN_PUBLIC_CACHE_DIR=/srv/aibertai/design-cache
```

启用缓存的 Compose 部署需要 Python 3.9 或以上。启动前，`stack.sh up` 会校验缓存中的 ZIP 和清单，有错误时会列出资源和文件路径，并在构建或停服前退出。手工部署时，先对待发布目录执行相同的校验，再切换缓存或重启 Go 后端。

```bash
python3 backend/tools/designcache/sync.py /srv/aibertai/design-cache --verify
```

通过统一入口访问 `/api/v1/design-resources/public-cache/catalog/templates?page_size=1`，应返回 HTTP 200，且 `data.items` 中有案例。再用桌面端登录同一个入口，打开「海报 → 设计案例」，检查案例和缩略图是否显示。升级时复用服务器上的缓存目录和环境配置。

## 业务和验证入口

- **管理后台**支持成员、模型、知识库、资源和费用设置。在「其他设置 → 知识库设置」中选择已启用的 OpenAI 兼容 Embedding 模型作为默认模型。已有绑定的知识库可在详情页切换模型并重建索引。Reranker 通过兼容的 `/rerank` 接口调用，失败时沿用原排序。文档视觉解析使用支持图片输入的 Chat Completions 模型，解析 PDF 需要服务端 PATH 中的 Poppler `pdftoppm`。界面开发和验证见[管理后台说明](admin/README.md)。
- **设计资源**通过后台导入资源包，或由部署方提供私有后端的本地目录缓存。设计案例、设计系统和媒体从已登录的 AIbertAI 服务读取。设计风格的目录与缩略图随员工端提供。[资源导入与缓存说明](design/design-resource-import.md)
- **远程执行**使用后端中转和设备审批，身份保存在 `AIBERTAI_RUNTIME_STATE_DIR`。后端路由和授权见[远程执行中转](backend/README.md#远程执行中转)。手工部署共享任务见[共享配置](../../../scripts/aibert-dev/README.md#企业技能mcp-与共享)。
- **桌面端开发**常规改动用源码检查和针对性联调验证。安装包在需要跨设备验收或发版时构建。[Desktop 开发与验证](../../../docs/dev-rules/desktop-development.md)

常规检查：

```bash
make -C backend check
pnpm -C admin test
pnpm -C admin build
```

## 文档入口

- 部署、地址、环境变量与升级由本页维护。
- 接口以 [OpenAPI](backend/api/README.md) 为准，排障、数据库和后端配置见 [后端说明](backend/README.md)。
- 页面组件和浏览器验证见 [管理后台说明](admin/README.md)，桌面开发与验证见 [Desktop 开发指南](../../../docs/dev-rules/desktop-development.md)。

`design/` 中带日期的方案和实施记录供查阅历史。交付改动直接更新对应的现行入口，验证截图和本机编译缓存留在临时目录。已由现行指南覆盖的过程清单可从仓库移除，历史在 Git 中查询。

# SuperMemo Plan Sync Server

自建同步服务，使用 Docker Compose、Node 24、Fastify 和 SQLite。

首次运行前创建服务密钥和无默认值的账号密码文件，然后执行：

```sh
mkdir -p data secrets
openssl rand -hex 32 > secrets/jwt_secret
printf '%s' 'use-a-long-random-password' > secrets/admin_password
chmod 600 secrets/jwt_secret secrets/admin_password
docker compose up -d --build
```

首个账号通过初始化命令创建（没有公开注册）：

```sh
docker compose exec -e SYNC_ADMIN_PASSWORD_FILE=/run/secrets/admin_password supermemo-plan-sync node dist/server/src/index.js --create-user your-name
```

服务默认只绑定 `127.0.0.1:8787`。公网使用 HTTPS 反向代理，不要直接暴露 HTTP 端口。

桌面客户端取得编辑权后，可通过 `/v1/execution/end-day` 原子结束当前执行会话并保存日终复盘。请求会校验计划版本、会话版本和编辑权代次，带相同请求 ID 的重试会返回原结果，不会重复创建版本或结束会话。复盘随计划版本和历史记录保存；本机 `.txt` 仍由桌面端写入。

## 使用 systemd 管理已部署的服务

采用 `supermemo-plan-sync.service` 的主机使用独立的 Node 24 运行环境，安装目录为 `/opt/supermemo-plan-sync`。服务以 `smpsync` 用户运行，数据库位于 `server/data`，凭据位于 `server/secrets`。同一实例不要同时启动 Docker Compose。以下命令在服务器上以 root 执行。

```sh
cd /opt/supermemo-plan-sync/server
systemctl status supermemo-plan-sync --no-pager
curl -fsS http://127.0.0.1:8787/health
journalctl -u supermemo-plan-sync -n 30 --no-pager
```

升级前先进行一致性备份。保留 `data`、`backups` 和 `secrets`，更新源码与依赖后重新编译，执行 `systemctl restart supermemo-plan-sync`，再检查上面的健康接口。

```sh
cd /opt/supermemo-plan-sync/server
runuser -u smpsync -- env SYNC_DATA_DIR="$PWD/data" ../runtime/bin/node dist/server/src/index.js --backup "$PWD/backups/sync-$(date +%Y%m%d%H%M%S).sqlite"
```

## 跨设备增量同步

Android 应用在 WebView 内从 `https://appassets.androidplatform.net` 读取随包发布的界面。服务端需要将 `CORS_ORIGIN` 设为该来源，并允许反向代理转发 WebSocket 升级。登录及快照请求仍须通过服务端认证。

公网地址和监听端口由部署者自行选择。请使用设备信任的 HTTPS 证书，在各客户端的同步设置中填写服务地址。

首次连接时，客户端请求 `GET /v1/snapshot` 获取全部日程、编辑权、执行会话和游标。收到 WebSocket 变更通知后，客户端用上一次成功应用的游标请求 `GET /v1/snapshot?after=游标`。同一日程只返回最新版本，单纯续租时日程列表为空。编辑权、执行状态和游标与日程来自同一笔 SQLite 事务。

断线后客户端先补拉再重新订阅，同时每分钟检查一次，避免静默断线造成遗漏。游标超出服务端保留范围时，服务端自动返回全量快照。客户端按日程 ID 合并，返回结果中缺少某份日程不代表它已被删除。

## 云端历史版本

每份日程保留最近 30 个旧版本。`GET /v1/plans/:id/history` 列出历史记录，`GET /v1/plans/:id/history/:versionId` 获取对应内容。恢复时调用 `POST /v1/plans/:id/history/:versionId/restore`，其中 `versionId` 使用列表返回的记录 ID，`baseVersion` 使用预览时的云端当前版本号。请求还需携带 `deviceId`、`leaseEpoch` 和 `requestId`。

服务端在同一事务中校验编辑权、版本归属、当前版本号和已结束日程的冻结规则，成功后生成新版本并通知其他设备。重试同一请求请沿用原请求 ID。已有部署需同步升级服务端才能使用恢复接口，现有 SQLite 表结构无需调整。

## 备份、升级与恢复

在线一致性备份由 SQLite backup API 生成，不直接复制正在写入的主文件：

```sh
mkdir -p backups
backup_name="sync-backup-$(date +%Y%m%d%H%M%S).sqlite"
docker compose exec supermemo-plan-sync node dist/server/src/index.js --backup "/data/$backup_name"
docker compose cp "supermemo-plan-sync:/data/$backup_name" "./backups/$backup_name"
```

升级前先运行上述备份，再执行：

```sh
docker compose build --pull
docker compose run --rm supermemo-plan-sync node dist/server/src/index.js --migrate
docker compose up -d
```

恢复时先停止服务，把当前 `data` 目录改名保留，然后用完整的一致性备份建立新目录：

```sh
docker compose down
mv data "data.before-restore.$(date +%Y%m%d%H%M%S)"
mkdir data
cp backups/sync-backup-YYYYMMDDHHMMSS.sqlite data/sync.sqlite
docker compose up -d
```

启动后检查 `http://127.0.0.1:8787/health`。数据库版本高于当前服务支持版本时，服务会拒绝启动，避免由旧程序改写新数据库。

## 管理命令

重置密码会撤销所有设备、刷新令牌和编辑权，但保留日程与执行状态：

```sh
docker compose exec -e SYNC_ADMIN_PASSWORD_FILE=/run/secrets/admin_password supermemo-plan-sync node dist/server/src/index.js --reset-password your-name
```

紧急撤销所有会话但不修改密码：

```sh
docker compose exec supermemo-plan-sync node dist/server/src/index.js --revoke-all-sessions your-name
```

接口契约见 `openapi.yaml`。Caddy HTTPS 反向代理示例见 `Caddyfile.example`。

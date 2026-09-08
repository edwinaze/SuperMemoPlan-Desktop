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

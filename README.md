# SuperMemo Plan Desktop

一个兼容 SuperMemo Plan 文件格式的 Windows/macOS 日程规划工具。当前版本以原版紧凑表格、固定开始时间、刚性任务和比例分配算法为核心，手机远程控制暂不在范围内。

## 当前功能

- 原版 14 列计划表：`F`、`R`、`Start`、`Activity`、`Length`、`ActLen`、`ActShift`、`Total`、`OptLen`、`OptStart`、`OptShift`、`Marg`、`Delay`、`%`
- 全局最优时长分配，以及固定开始时间锚点之间的独立实际分配
- 刚性任务时长、跨午夜计划和冲突提示
- 新建、导入、保存、另存、HTML 导出、插入、删除、拖动排序、编辑、拆分、合并、开始、固定、调整、重置、日终复盘和撤销
- 延迟与活动分类统计
- SuperMemo `[Length]` / `[Schedule]` 文本格式、SOH `R,` 标记和历史基线负载的兼容读写
- 浏览器预览和 Tauri 2 桌面壳

真实 SuperMemo `.txt` 文件是主要存储格式。工作区会在本机保存草稿、已打开的日程和保存状态，下次启动时恢复。标题栏的 `*` 表示当前日程有未保存修改。

## 保存与恢复

- 新日程默认保存到程序目录的 `plans`。同名文件已存在时自动追加编号，不覆盖旧日程。
- 后续 Save 写回当前文件；Save as 成功后，新位置成为当前文件。取消或保存失败不会改变路径。
- 覆盖已有日程前保留 `原文件名.txt.bak`，再以临时文件原子替换正式文件。备份是上一版内容；恢复时可将备份复制为 `.txt` 后打开。
- Archive 先保存原日程，再生成独立副本；副本首次保存使用新文件，不沿用原日程路径。
- 关闭时可保存全部、保留草稿后退出或取消。保存失败会保留窗口和草稿。
- 紧凑截图在内存中生成并复制到剪贴板，不保存图片文件；Markdown 和 HTML 导出仍使用文件选择器。
- `End day review` 会先记录结束时间并显示计划/实际时长、超时和缩短差异；第二步可为选中任务填写说明和当天总结。提交后日程表冻结，复盘仍可从菜单重新打开编辑。复盘会写入 `.txt` 的 `[SuperMemoPlanDesktop]` 元数据，并可通过 `Export analysis HTML` 或 `Export analysis Markdown` 导出分析表格。
- 非法活动记录会提示文件名和行号并拒绝导入，不替换当前工作区。

## 0.1.7 更新

- 防覆盖：打开文件时记录内容版本，保存前再次核对；文件被外部修改、删除或旧版本信息无法核实时停止保存。冲突窗口可另存副本或载入磁盘版本；载入前，当前内容会保留为另一份独立草稿。重复打开同一路径会切换到已有日程，另存为不能覆盖另一份已打开的日程。
- 新版重复启动时聚焦已有窗口。不主动关闭缺少单实例保护的旧版程序；同时使用原版 SuperMemo 或旧版时，仍需留意保存冲突。
- 历史版本：每次覆盖保存前，在文件旁的 `.history` 子目录保存旧内容，每个文件保留最近 30 个版本，超出后淘汰最旧版本；原有 `.txt.bak` 继续保留。菜单 `Version history` 可预览并 `Restore draft`，恢复操作不会立即写盘，也可以撤销。历史记录从新版开始保存，不会凭空补回早期版本。
- 每份日程独立保留最多 100 次撤销/重做，切换日程不会清空。一次聚焦期间的连续输入合为一次操作；工具栏提供箭头按钮，Windows 支持 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z，Mac 支持 Cmd+Z / Cmd+Shift+Z。编辑框聚焦时保留其原生文本撤销。编辑操作历史仅保留在本次运行中，草稿仍可跨次启动恢复。

## 任务闹钟

- 点击工具栏铃铛 `Task alarms`，选择日程和计划开始日期，勾选 `Enabled`。一次绑定一份日程；查看其他日程不会切换提醒对象。
- 到任务计算出的实际开始时间时，Windows 显示系统消息通知，macOS 显示通知中心消息，同时在应用内显示任务名称。提示音每 5 秒重复一次，直到用户在应用内将提醒标记为已处理；关闭提醒、归档或终止计划也会停止声音。内置 Ding（单响）、Chime（双音）、Bell（铃声）、Beep（蜂鸣），可以调节音量、试听，并独立关闭系统通知。提示音在本地生成，不下载音频，不产生声音文件。
- 设置会保留到下次启动；日程时间修改后更新后续提醒。跨午夜任务按所选计划日期计算，不会自动每天重复。归档、终止或关闭提醒会取消后续任务提醒。
- Windows/macOS 的计时和提示音在桌面后端运行，最小化仍有效；关闭程序或电脑休眠期间不能响铃，也不会唤醒电脑。程序运行中从休眠恢复，只提醒仍在进行的任务，不补播已结束的任务；重新启动不会补播已过的开始时间。
- 系统通知是否显示取决于系统通知权限、勿扰模式和应用安装状态。Windows 建议使用安装包版本以注册通知身份；直接运行版仍有应用内提醒和提示音。浏览器预览依赖网页计时和浏览器音频权限，不代表桌面后台可靠性。

## 自建同步服务（首期）

`server/` 是独立的 Docker 化同步服务，使用 Node 24、Fastify 和 SQLite。它保存结构化日程、历史版本、单设备编辑权和当前执行会话；本机 `.txt`、文件路径、提示音和密码不会上传。

```sh
cd server
mkdir -p data secrets
openssl rand -hex 32 > secrets/jwt_secret
printf '%s' 'use-a-long-random-password' > secrets/admin_password
chmod 600 secrets/jwt_secret secrets/admin_password
docker compose up -d --build
docker compose exec -e SYNC_ADMIN_PASSWORD_FILE=/run/secrets/admin_password supermemo-plan-sync node dist/server/src/index.js --create-user your-name
```

桌面端点击工具栏云朵按钮连接服务端。首次连接只发布你勾选的日程；连接成功后，已发布日程的编辑会自动同步。另一设备需要接管编辑权后才能修改，断网修改只保留为本地草稿。`server/openapi.yaml` 描述首期 REST API，WebSocket 事件用于后续网页和手机端。

服务端默认绑定本机 `127.0.0.1:8787`。公网使用 HTTPS 反向代理，示例见 `server/Caddyfile.example`。一致性备份、升级、迁移和恢复命令见 `server/README.md`；不要复制 SQLite 正在使用中的主文件充当备份。WebDAV 暂未接入首期服务，它会作为后续独立同步模式，不能与本服务同时双向写入。

## 本地运行

项目使用 pnpm。若系统没有 Node，可使用 Codex 工作区附带的 Node 运行时。

```powershell
pnpm install
pnpm dev
```

默认预览地址是 <http://127.0.0.1:4173/>。

```powershell
pnpm typecheck
pnpm test
pnpm build
```

## 桌面构建

安装 Rust stable、Cargo 以及平台对应的 Tauri 2 系统依赖后运行：

```powershell
pnpm tauri dev
pnpm tauri build
```

Windows 使用 WebView2；macOS 使用系统 WebKit。桌面文件选择器允许直接打开多个历史 Plan 文件，保存时仍写回 SuperMemo 文本格式。

macOS 的 `.app` / `.dmg` 构建配置已提供，需在安装 Xcode Command Line Tools 和 Rust 的 Mac 上运行 `pnpm build:mac`。macOS 默认保存到 `.app` 旁的 `plans`，不修改应用包内部；应用所在目录需可写。Windows 无法生成可运行的 macOS 安装包。文件写入备份测试可运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib`，不会启动桌面界面。

## 兼容说明

- 历史导入中的未知 SOH 负载会原样保留，并在诊断信息中标记。
- 同时有 R 标记和历史基线时，活动行保留原版 `SOH R,` 编码，基线存放在附加的 `[SuperMemoPlanDesktop]` 段中；该段也保存归档和终止状态。普通历史文件的读写格式不变。经过原版 SuperMemo 再次保存时，附加元数据是否保留尚未验证。
- 提前终止后，实际分配不超过计划结束时间；超出结束时间的后续任务保留在表中，实际时长为零。未终止计划存在越界固定时间时会报告冲突。
- 计算过程保留分数秒，表格只在显示时取整。
- `F` 只固定任务开始时间；`R` 只固定比例分配中的任务时长。
- `Marg` 限制在 2 到 10 分钟。
- 原版没有公开 `Delay` 的全部内部舍入规则，少数边界值可能与原程序相差 0.1 分钟。

算法与行为参考：[SuperMemo Plan 官方帮助](https://www.super-memory.com/help/plan.htm)。

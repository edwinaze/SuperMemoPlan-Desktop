# SuperMemo Plan Desktop

一个兼容 SuperMemo Plan 文件格式的 Windows/macOS 日程规划工具。Android 端提供触屏时间线，与桌面端使用同一套排程、离线队列、冲突管理和云端历史记录。

## 桌面版 v1.0.1

[版本下载与校验文件](https://github.com/edwinaze/SuperMemoPlan-Desktop/releases/tag/v1.0.1)

| 平台 | 文件 | 使用方式 |
| --- | --- | --- |
| Windows x64 | `SuperMemoPlan-1.0.1-Windows-x64.exe` | 放入可写目录，双击启动。 |
| Windows x64 安装版 | `SuperMemoPlan-1.0.1-Windows-x64-Setup.exe` | 运行安装程序。需要系统通知时优先选择此版本。 |
| macOS 通用版 | `SuperMemoPlan-1.0.1-macOS-universal.dmg` | 支持 Apple 芯片和 Intel。打开镜像，将应用复制到本机后启动。 |

Windows 包未使用代码签名证书。macOS 包使用临时签名，未经 Apple 公证。系统可能提示无法验证开发者。可用发布页中的 `SHA256SUMS.txt` 核对文件。

### 桌面操作预览

下面的动图使用示例日程录制，展示修改任务时长、自动重排、查看时长变化和分类统计。

![SuperMemo Plan 桌面版操作演示](docs/desktop-preview.gif)

## 跨设备使用（桌面 1.0.1 / Android 0.1.11）

1. 桌面端点击云朵，Android 端打开「设置 → 同步」。填写自己的同步服务地址。首次登录先点「测试连接」，再输入同步账号和密码。
2. 在有编辑权的设备上勾选要分享的本地日程，点击 `Publish selected`。新建日程默认存在本机。其他设备登录同一账号后，可从顶部日程列表中选择带有 `Cloud` 标记的日程。
3. 切换设备时先等待上传队列清空，再使用 `Release editing` 和 `Acquire editing`。如果另一台设备不在线，可使用 `Take over editing` 接管。发生冲突时请先对照两份日程。
4. 手机端在「设置 → 云端历史」查看已同步日程的版本。同步冲突也可在设置中处理。文件读写、导出和后台铃声仍由桌面端提供。

### Android 操作

- 「日程」顶部显示 00–24 时的时间轴。白线表示当前时间，橙色区间对应列表中整行高亮的当前任务。
- 点击顶部日程名称切换日程。下拉列表显示本地或云端、任务数和时间范围，当前选项带勾。
- 右滑任务至出现「松手开始」后松手，任务开始时会播放彩片动画。未达到距离或滑回原位不会启动任务。云端任务在服务器确认后播放动画。
- 0 分钟的占位任务不会被标成「进行中」。主动右滑开始这类任务时，仅为该项补上默认的 30 分钟计划时长，其他占位项保持原样。实际时间仍由日程的可用时长与固定开始时间决定。
- 单击任务不执行操作。左滑可修改或删除，操作按钮已展开时右滑只收起按钮。长按任务至浮起后上下拖动，松手完成排序。误操作可以点撤销。
- 编辑任务时，点「开始时间」滚动选择时、分、上午或下午。清除固定时间后自动排程。时长可选 30、60、120、150 分钟，点「自定义」后输入其他分钟数。
- 「复盘」标签页支持填写总结和任务备注，切换标签页保留草稿。首次保存复盘将结束日程并锁定任务列表。
- 首次启动时，Android 13 及以上会请求通知权限。请在「设置 → 任务通知」检查授权，在「设置 → 准时提醒」检查系统闹钟权限。未开启准时提醒时，后台通知可能延迟。
- 系统按当前选中日程中尚未开始的任务安排通知。切换或编辑日程后会更新提醒，结束日程后取消。应用进程退出后仍按最后一次排程提醒，另一台设备的改动需要等手机同步后生效。
- 默认使用简体中文，可在「设置 → 语言」切换为 English，选择保存在本机。

Android 构建包含离线界面。刷新令牌由 Android Keystore 中的密钥加密，应用数据被清除时未发布的本地日程也会丢失。升级请使用同一签名密钥覆盖安装。

### 构建个人版本

- macOS 源码包包含 `build-macos.command`。在 Mac 安装 Xcode Command Line Tools、Rust、Node.js 24 和 pnpm 后，解压到可写目录，进入项目运行 `bash build-macos.command`。构建结果位于 `src-tauri/target/release/bundle`。
- Android 需要 Windows、PowerShell 7.4 或更新版、JDK 17 以上、Android SDK Platform 35 和 Build Tools 35.0.0。安装前端依赖后运行 `./android/build.ps1`。可通过 `-Sdk` 传入 SDK 目录。个人签名文件位于当前用户的 `%LOCALAPPDATA%\SuperMemoPlan\signing`，口令受 Windows DPAPI 保护。请妥善备份签名材料，不要随源码或 APK 分发。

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

桌面端点击工具栏云朵按钮连接服务端。只有你勾选并发布的日程会上传，之后的编辑会自动同步。另一设备可实时查看更新，接管编辑权后才能修改。桌面端通过 WebSocket 接收变更通知并增量拉取，断线后自动补拉。离线编辑会保留在本地，恢复编辑权后再提交。点击 `Pull server plans` 可手动从服务器重新读取全部日程。接口见 `server/openapi.yaml`。

新安装的客户端不预填同步地址。请在同步设置中输入自己的 HTTPS 服务地址，例如 `https://sync.example.com`。登录成功后仅在本机记住该地址。切换服务器前请先同步待上传的修改并退出登录。

桌面端默认验证系统信任的 HTTPS 证书。使用私有 CA 时，可以将 `sync-ca.json` 放入当前用户的应用配置目录，Windows 使用 `%APPDATA%\com.supermemoplan.desktop`，macOS 使用 `~/Library/Application Support/com.supermemoplan.desktop`。配置只影响匹配的 HTTPS 服务及对应的 WebSocket 连接，不会自动填入服务器地址或修改系统信任库。Android 使用系统信任的证书。

```json
{
  "origin": "https://sync.example.com",
  "pem": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"
}
```

`origin` 填写协议、主机及非默认端口，省略路径和末尾斜杠。`pem` 只填写你已核验的 CA 公共证书。请勿放入私钥或将本机配置提交到仓库。

### 同步冲突

如果本机有未提交的修改，云端也出现了不同的新版本，客户端会先把本地草稿保存在本机 IndexedDB，再显示云端版本。冲突草稿按服务地址和账号隔离，重启后连接同一账号仍可处理。处理前暂停编辑这份日程，其他日程可继续使用。

点击状态栏 `Sync conflicts` 或云朵菜单里的 `Review sync conflicts`，选择草稿并对照云端版本。勾选 `Show differences only` 可只看有变化的字段。

- `Keep server` 确认后丢弃选中的冲突草稿，保留云端版本。
- `Keep both` 保留云端版本，把本地草稿另存为独立日程。副本不绑定原文件，也不会自动上传。
- `Keep local` 需要编辑权。确认后将草稿发布为新版本，原云端版本进入历史记录。若预览后云端再次变化，点击 `Refresh` 重新比较。

### 云端历史版本

选中已同步的日程，打开菜单 `Cloud history`，可对比最近 30 个历史版本和当前云端内容。`Restore version` 需要编辑权，确认后会创建新版本，原来的当前版本仍可从历史中找回。已结束日程的安排保持冻结。只读设备可使用 `Open as local copy` 把旧版本打开为独立本地日程。

冲突处理和云端恢复都不会自动覆盖本机的 `.txt` 文件。需要写回文件时请手动保存。菜单 `Version history` 仍用于本机文件的历史记录。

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

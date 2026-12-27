import { mobile } from "./mobile";

export const languageKey = "supermemo-plan-phone-language";

export function phoneLanguage() {
  return mobile && localStorage.getItem(languageKey) !== "en" ? "zh" : "en";
}

// The desktop always uses the original copy, even in a Chinese system locale.
export function tr(english: string, chinese: string) {
  return phoneLanguage() === "zh" ? chinese : english;
}

const translations: Record<string, string> = {
  online: "已连接", connecting: "连接中", syncing: "同步中", offline: "离线", readonly: "只读",
  "storage-error": "存储异常", Ready: "就绪", "Previous workspace restored": "已恢复本机日程",
  "Last change undone": "已撤销", "Last change redone": "已重做",
  "Execution started on sync server.": "已开始执行云端日程",
  "Opened a separate local copy.": "已打开独立的本地副本", "Kept the server version.": "已保留云端版本",
  "Saved a new cloud version.": "已保存新的云端版本", "Signed out.": "已退出登录",
  "Editing rights released.": "已释放编辑权", "Device access revoked.": "已撤销设备访问权限",
  "Server health check failed.": "无法连接同步服务器",
  "Automatic sync reconnect failed: Error: Login required": "请在设置中重新登录",
  "Error: Enter the password to sign in on this device.": "首次登录此设备需要密码",
  "Error: INVALID_CREDENTIALS": "账号或密码错误", "Error: UNAUTHORIZED": "账号或密码错误，或登录已过期",
  "Error: LEASE_HELD": "另一台设备正在编辑", "Error: RATE_LIMITED": "尝试过于频繁，请稍后重试",
  "Acquire editing rights to publish changes.": "取得编辑权后才能发布更改。",
  "The server version changed. Refresh before restoring.": "云端已更新，请刷新后再恢复。",
  "Resolve this plan’s sync conflicts before restoring.": "请先处理这份日程的同步冲突。",
  "Wait for this plan’s edits to sync before restoring.": "请等待当前更改同步后再恢复。",
  "Keep a local copy of this review. End the active day from the plan menu.": "请保留本地副本，在复盘页结束日程。",
  "The server plan has ended. Its earlier schedule is available as a local copy.": "云端日程已结束，早期版本可作为本地副本打开。",
  "The two versions are identical.": "两个版本内容相同。",
  "The server changed. Refresh and compare again.": "云端已更新，请刷新并重新比较。",
  "This plan has ended. Its schedule is frozen. You can keep a local copy.": "该日程已结束，可保留本地副本。",
  "Editing rights expired. Acquire them in Sync server.": "编辑权已过期，请在同步设置中重新获取。",
  "This version is no longer available. Refresh the list.": "该版本已失效，请刷新列表。",
  "Keep server": "保留云端", "Keep both": "保留两份", "Keep local": "保留本机",
  "Open as local copy": "打开本地副本", "Restore version": "恢复版本",
  "Discard this conflicting local draft and keep the server version.": "将丢弃此本地草稿，保留云端版本。",
  "Publish the local draft as a new version. The previous server version will remain in history.": "将本机草稿发布为新版本，原云端版本保留在历史记录中。",
  "Publish the selected revision as a new version. The current server version will remain in history.": "将所选历史记录恢复为新版本，当前版本仍会保留。",
  "Conflicting edits saved. Compare both versions in Sync conflicts.": "已保存冲突草稿，请在设置中对比版本。",
  "Server version changed. Review saved drafts in Sync conflicts.": "云端版本有变化，请在设置中处理冲突。",
  "Review saved as a conflicting draft. Compare it with the server version.": "复盘草稿已保留，请与云端版本对比。",
  "A segment containing only rigid activities does not fill its available time.": "固定时长任务未占满可用时间。",
};

export function notice(value: string) {
  if (phoneLanguage() === "en") return value;
  return translations[value] ?? value
    .replace(/^Pulled (\d+) plan\(s\) from server\./, "已获取 $1 份云端日程")
    .replace(/^Published (\d+) plan\(s\)\./, "已发布 $1 份日程")
    .replace(/^Connection successful \(database schema (\d+)\)\./, "连接成功（数据库版本 $1）")
    .replace(/^Day review saved for (.*)/, "已保存复盘 · $1")
    .replace(/^Row (\d+): fixed start (.*) is after the plan end\./, "第 $1 项的开始时间 $2 晚于日程结束时间")
    .replace(/^Rows (\d+)-(\d+): /, "第 $1–$2 项 · ")
    .replace(/Rigid activities require (\d+) minutes, but the segment has (\d+) minutes./, "固定任务需要 $1 分钟，可用 $2 分钟")
    .replace(/A segment containing only rigid activities does not fill its available time./, "固定时长任务未占满可用时间")
    .replace(/^Connection failed: /, "连接失败 · ").replace(/^Remote start failed: /, "开始失败 · ")
    .replace(/^Could not refresh devices: /, "设备列表刷新失败 · ").replace(/^Pull failed: /, "获取日程失败 · ")
    .replace(/^Release failed: /, "释放编辑权失败 · ").replace(/^Revoke failed: /, "撤销设备访问权限失败 · ")
    .replace(/^Could not open day review: /, "无法打开复盘 · ").replace(/^Day review save failed: /, "复盘保存失败 · ")
    .replace(/^Sync interrupted. Retrying: /, "同步中断，正在重试 · ").replace(/Failed to fetch/, "网络连接失败");
}

mod alarms;
mod storage;
mod sync;

use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_fs::FsExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Mutex::new(alarms::Scheduler::default()))
        .manage(sync::Connections::default())
        .setup(|app| {
            alarms::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_default_plan,
            save_plan_text,
            read_plan_file,
            plan_file_revision,
            list_plan_history,
            read_plan_history,
            alarms::configure_alarm,
            alarms::acknowledge_alarm,
            alarms::preview_alarm,
            alarms::request_alarm_notifications,
            sync::sync_request,
            sync::sync_events,
            sync::sync_events_close,
            sync::sync_credential
        ])
        .run(tauri::generate_context!())
        .expect("error while running SuperMemo Plan Desktop");
}

#[tauri::command]
fn save_default_plan(
    app: tauri::AppHandle,
    file_name: String,
    text: String,
) -> Result<serde_json::Value, String> {
    let executable_dir = std::env::current_exe()
        .map_err(|error| format!("Could not locate executable: {error}"))?
        .parent()
        .map(|path| path.to_path_buf())
        .ok_or_else(|| "Executable has no parent directory".to_string())?;
    #[cfg(target_os = "macos")]
    let executable_dir = executable_dir
        .ancestors()
        .find(|path| path.extension().is_some_and(|extension| extension == "app"))
        .and_then(|bundle| bundle.parent())
        .unwrap_or(&executable_dir)
        .to_path_buf();
    let path = storage::save_new_plan(&executable_dir.join("plans"), &file_name, &text)
        .map_err(|error| format!("Could not save plan: {error}"))?;
    app.fs_scope()
        .allow_file(&path)
        .map_err(|error| error.to_string())?;
    Ok(
        serde_json::json!({ "path": path.to_string_lossy(), "revision": storage::text_revision(&text) }),
    )
}

fn check_access(app: &tauri::AppHandle, path: &str) -> Result<(), String> {
    if !app.fs_scope().is_allowed(&path) {
        return Err("File access expired. Open this plan again or use Save as.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn save_plan_text(
    app: tauri::AppHandle,
    path: String,
    text: String,
    expected_revision: Option<String>,
) -> Result<String, String> {
    check_access(&app, &path)?;
    storage::save_existing_plan(
        std::path::Path::new(&path),
        &text,
        expected_revision.as_deref(),
    )
    .map_err(|error| format!("Could not save plan: {error}"))
}

#[tauri::command]
fn read_plan_file(app: tauri::AppHandle, path: String) -> Result<storage::PlanFile, String> {
    check_access(&app, &path)?;
    storage::read_plan(std::path::Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn plan_file_revision(app: tauri::AppHandle, path: String) -> Result<String, String> {
    check_access(&app, &path)?;
    storage::revision(std::path::Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_plan_history(
    app: tauri::AppHandle,
    path: String,
) -> Result<Vec<storage::HistoryEntry>, String> {
    check_access(&app, &path)?;
    storage::list_history(std::path::Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_plan_history(app: tauri::AppHandle, path: String, id: String) -> Result<String, String> {
    check_access(&app, &path)?;
    storage::read_history(std::path::Path::new(&path), &id).map_err(|e| e.to_string())
}

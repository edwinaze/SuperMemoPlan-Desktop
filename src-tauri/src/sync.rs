use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, net::IpAddr, sync::Mutex, time::Duration};
use tauri::ipc::Channel;

#[derive(Default)]
pub struct Connections(Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>);

fn base_url(base: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(base).map_err(|_| "Invalid server address")?;
    let local = url.host_str().is_some_and(|host| {
        host.eq_ignore_ascii_case("localhost")
            || host
                .trim_start_matches('[')
                .trim_end_matches(']')
                .parse::<IpAddr>()
                .is_ok_and(|address| address.is_loopback())
    });
    if !(url.scheme() == "https" || (url.scheme() == "http" && local))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Use HTTPS (HTTP is allowed only on loopback).".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn sync_request(
    base: String,
    path: String,
    method: String,
    token: Option<String>,
    body: Option<Value>,
) -> Result<Value, String> {
    base_url(&base)?;
    if !(path == "/health" || path.starts_with("/v1/"))
        || path.contains("..")
        || path.contains('\\')
    {
        return Err("Invalid API path".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "Network setup failed")?;
    let method = match method.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "DELETE" => reqwest::Method::DELETE,
        _ => return Err("Invalid method".into()),
    };
    let mut request = client.request(method, format!("{}{}", base.trim_end_matches('/'), path));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .await
        .map_err(|_| "Connection failed. Check address, HTTPS certificate and network.")?;
    let status = response.status().as_u16();
    if response.content_length().unwrap_or(0) > 20 * 1024 * 1024 {
        return Err("Response is too large".into());
    }
    let body = response
        .json::<Value>()
        .await
        .map_err(|_| "Invalid server response")?;
    Ok(json!({"status":status,"body":body}))
}

#[tauri::command]
pub async fn sync_events(
    state: tauri::State<'_, Connections>,
    id: String,
    base: String,
    token: String,
    after: u64,
    channel: Channel<Value>,
) -> Result<(), String> {
    let mut url = base_url(&base)?;
    url.set_path(&format!("{}/v1/events", url.path().trim_end_matches('/')));
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme).map_err(|_| "Invalid scheme")?;
    let (mut stream, _) = tokio::time::timeout(
        Duration::from_secs(15),
        tokio_tungstenite::connect_async(url.as_str()),
    )
    .await
    .map_err(|_| "WebSocket timeout")?
    .map_err(|_| "WebSocket connection failed")?;
    stream
        .send(tokio_tungstenite::tungstenite::Message::Text(
            json!({"token":token,"after":after}).to_string().into(),
        ))
        .await
        .map_err(|_| "WebSocket authentication failed")?;
    let task = tauri::async_runtime::spawn(async move {
        while let Some(message) = stream.next().await {
            match message {
                Ok(tokio_tungstenite::tungstenite::Message::Text(text)) => {
                    if let Ok(value) = serde_json::from_str::<Value>(&text) {
                        if channel.send(value).is_err() {
                            break;
                        }
                    }
                }
                Ok(tokio_tungstenite::tungstenite::Message::Close(_)) | Err(_) => break,
                _ => {}
            }
        }
        let _ = channel.send(json!({"type":"closed"}));
    });
    let mut connections = state.0.lock().map_err(|_| "Connection state unavailable")?;
    if let Some(previous) = connections.insert(id, task) {
        previous.abort();
    }
    Ok(())
}

#[tauri::command]
pub fn sync_events_close(state: tauri::State<'_, Connections>, id: String) -> Result<(), String> {
    if let Some(task) = state
        .0
        .lock()
        .map_err(|_| "Connection state unavailable")?
        .remove(&id)
    {
        task.abort();
    }
    Ok(())
}

#[tauri::command]
pub async fn sync_credential(
    scope: String,
    action: String,
    value: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || credential(&scope, &action, value.as_deref()))
        .await
        .map_err(|_| "Secure storage unavailable".to_string())?
}
fn credential(scope: &str, action: &str, value: Option<&str>) -> Result<Option<String>, String> {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        let key = format!("{:x}", Sha256::digest(scope.as_bytes()));
        let entry = keyring::Entry::new("com.supermemoplan.sync", &key)
            .map_err(|_| "Secure storage unavailable")?;
        match action {
            "read" => match entry.get_password() {
                Ok(v) => Ok(Some(v)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err("Secure storage unavailable".into()),
            },
            "write" => {
                entry
                    .set_password(value.ok_or("Credential missing")?)
                    .map_err(|_| "Secure storage unavailable")?;
                Ok(None)
            }
            "delete" => {
                match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(_) => return Err("Secure storage unavailable".into()),
                };
                Ok(None)
            }
            _ => Err("Invalid secure-storage action".into()),
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (scope, action, value);
        Err("Secure storage unavailable: session-only credentials".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_url_rules() {
        assert!(base_url("https://my-server.example/sync").is_ok());
        assert!(base_url("http://127.0.0.1:8787").is_ok());
        assert!(base_url("http://127.0.0.2:8787").is_ok());
        assert!(base_url("http://[::1]:8787").is_ok());
        assert!(base_url("http://[::2]:8787").is_err());
        assert!(base_url("http://example.com").is_err());
        assert!(base_url("https://user:secret@example.com").is_err());
        assert!(base_url("file:///private").is_err());
    }
}

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Url};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

use crate::backend::Backend;

const PROGRESS_EVENT: &str = "app-update-progress";
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

pub struct AppUpdateState {
    checked: Mutex<Option<Update>>,
    downloaded: Mutex<Option<(String, Vec<u8>)>>,
    downloading: AtomicBool,
    installing: AtomicBool,
}

impl Default for AppUpdateState {
    fn default() -> Self {
        Self {
            checked: Mutex::new(None),
            downloaded: Mutex::new(None),
            downloading: AtomicBool::new(false),
            installing: AtomicBool::new(false),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckPayload {
    pub status: &'static str,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressPayload {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub finished: bool,
}

fn stop_backend_for_update(app: &AppHandle) {
    if let Some(backend) = app.try_state::<Backend>() {
        backend.shutdown_for_quit();
    }
}

fn build_updater(app: &AppHandle, timeout: Duration) -> Result<Updater, String> {
    let hook_handle = app.clone();
    let mut builder = app
        .updater_builder()
        .timeout(timeout)
        .on_before_exit(move || {
            // install_inner 先完成解压，在拉起 NSIS 前调用本钩子并随后 process::exit(0)。
            stop_backend_for_update(&hook_handle);
            hook_handle.cleanup_before_exit();
        });

    if let Ok(raw) = std::env::var("PERSONNEL_PLM_UPDATE_ENDPOINT") {
        let raw = raw.trim();
        if !raw.is_empty() {
            let url = Url::parse(raw).map_err(|e| format!("更新地址无效：{e}"))?;
            builder = builder
                .endpoints(vec![url])
                .map_err(|e| format!("更新地址配置失败：{e}"))?;
        }
    }

    builder.build().map_err(|e| format!("更新器初始化失败：{e}"))
}

fn up_to_date(current_version: &str) -> UpdateCheckPayload {
    UpdateCheckPayload {
        status: "up-to-date",
        current_version: current_version.to_string(),
        version: None,
        notes: None,
        pub_date: None,
    }
}

fn available_payload(update: &Update) -> UpdateCheckPayload {
    UpdateCheckPayload {
        status: "available",
        current_version: update.current_version.clone(),
        version: Some(update.version.clone()),
        notes: update.body.clone(),
        pub_date: update.date.map(|d| d.to_string()),
    }
}

pub fn format_update_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("404") || lower.contains("not found") {
        "暂未获取到更新清单，可能新版本尚未发布完成，请稍后重试。".to_string()
    } else if lower.contains("timeout") || lower.contains("timed out") {
        "连接更新服务器超时，请检查网络后重试。".to_string()
    } else if lower.contains("signature") || lower.contains("verify") {
        "更新包签名校验未通过，已阻止安装。".to_string()
    } else if lower.contains("json") || lower.contains("deserialize") || lower.contains("parse") {
        "更新信息解析失败，请稍后重试。".to_string()
    } else {
        format!("更新操作失败：{raw}")
    }
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    state: tauri::State<'_, AppUpdateState>,
) -> Result<UpdateCheckPayload, String> {
    let updater = build_updater(&app, CHECK_TIMEOUT)?;
    let result = updater.check().await.map_err(|e| format_update_error(&e.to_string()))?;
    match result {
        Some(update) => {
            if let Ok(mut guard) = state.checked.lock() {
                *guard = Some(update.clone());
            }
            Ok(available_payload(&update))
        }
        None => {
            let current = app.package_info().version.to_string();
            if let Ok(mut guard) = state.checked.lock() {
                *guard = None;
            }
            Ok(up_to_date(&current))
        }
    }
}

#[tauri::command]
pub async fn updater_download(
    app: AppHandle,
    state: tauri::State<'_, AppUpdateState>,
) -> Result<UpdateCheckPayload, String> {
    let target_version = state
        .checked
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|u| u.version.clone()));

    if let Some(version) = &target_version {
        let already = state
            .downloaded
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|(v, bytes)| v == version && !bytes.is_empty()))
            .unwrap_or(false);
        if already {
            if let Some((_, bytes)) = state.downloaded.lock().ok().and_then(|g| g.clone()) {
                let _ = app.emit(
                    PROGRESS_EVENT,
                    UpdateProgressPayload { downloaded: bytes.len() as u64, total: Some(bytes.len() as u64), finished: true },
                );
            }
            if let Some(update) = state.checked.lock().ok().and_then(|g| g.clone()) {
                return Ok(available_payload(&update));
            }
        }
    }

    if state
        .downloading
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("更新包正在后台下载中，请稍候。".to_string());
    }

    let result = run_download(&app, &state).await;
    state.downloading.store(false, Ordering::SeqCst);
    result
}

async fn run_download(app: &AppHandle, state: &AppUpdateState) -> Result<UpdateCheckPayload, String> {
    let updater = build_updater(app, DOWNLOAD_TIMEOUT)?;
    let update = updater
        .check()
        .await
        .map_err(|e| format_update_error(&e.to_string()))?
        .ok_or_else(|| "该更新已下架或版本已变化，请重新检查更新。".to_string())?;

    let downloaded = Arc::new(AtomicU64::new(0));
    let last_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));
    let emit_app = app.clone();
    let progress_downloaded = Arc::clone(&downloaded);
    let progress_last = Arc::clone(&last_emit);

    let bytes = update
        .download(
            move |chunk_len, total| {
                let sum = progress_downloaded.fetch_add(chunk_len as u64, Ordering::SeqCst) + chunk_len as u64;
                let mut guard = match progress_last.lock() {
                    Ok(g) => g,
                    Err(_) => return,
                };
                if guard.elapsed() >= Duration::from_millis(200) {
                    *guard = Instant::now();
                    let _ = emit_app.emit(
                        PROGRESS_EVENT,
                        UpdateProgressPayload { downloaded: sum, total, finished: false },
                    );
                }
            },
            || {},
        )
        .await
        .map_err(|e| format_update_error(&e.to_string()))?;

    let total = bytes.len() as u64;
    if let Ok(mut guard) = state.checked.lock() {
        *guard = Some(update.clone());
    }
    if let Ok(mut guard) = state.downloaded.lock() {
        *guard = Some((update.version.clone(), bytes));
    }
    let _ = app.emit(
        PROGRESS_EVENT,
        UpdateProgressPayload { downloaded: total, total: Some(total), finished: true },
    );
    Ok(available_payload(&update))
}

#[tauri::command]
pub async fn updater_install_and_restart(
    app: AppHandle,
    state: tauri::State<'_, AppUpdateState>,
) -> Result<(), String> {
    if state
        .installing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("正在执行更新安装，请勿重复点击。".to_string());
    }

    let result = run_install(&app, &state).await;
    state.installing.store(false, Ordering::SeqCst);
    result
}

#[allow(unreachable_code)]
async fn run_install(app: &AppHandle, state: &AppUpdateState) -> Result<(), String> {
    let (version, bytes) = state
        .downloaded
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|(_, b)| !b.is_empty())
        .ok_or_else(|| "更新包尚未下载完成，请先下载更新。".to_string())?;

    let update = state
        .checked
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|u| u.version == version)
        .ok_or_else(|| "更新版本状态已变化，请重新下载更新包。".to_string())?;

    let outcome = tauri::async_runtime::spawn_blocking(move || update.install(&bytes))
        .await
        .map_err(|e| format!("更新安装任务异常：{e}"))?;

    match outcome {
        Ok(()) => {
            // Windows 安装成功时插件内部已启动 NSIS 并退出当前进程，不会走到这里。
            #[cfg(not(windows))]
            {
                stop_backend_for_update(app);
                app.restart();
            }
            Ok(())
        }
        Err(error) => {
            // Windows 只有在拉起安装器前失败才会返回错误；若后台已在钩子里停止则重新拉起，避免界面失去后台。
            #[cfg(windows)]
            {
                let need_restart = app.try_state::<Backend>().map(|b| !b.is_alive()).unwrap_or(false);
                if need_restart {
                    if let Ok(backend) = Backend::start(app.clone()) {
                        app.manage(backend);
                    }
                }
            }
            Err(format_update_error(&error.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::format_update_error;

    #[test]
    fn formats_common_update_failures_in_readable_chinese() {
        assert!(format_update_error("error status 404 Not Found").contains("更新清单"));
        assert!(format_update_error("operation timed out").contains("超时"));
        assert!(format_update_error("minisign signature verification failed").contains("签名"));
        assert!(!format_update_error("expected value at line 1").is_empty());
    }
}

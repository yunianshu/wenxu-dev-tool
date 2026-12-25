use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri_plugin_updater::UpdaterExt;

const TEST_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDNCQTAyQUI1MzM2M0UyQTQKUldTazRtTXp0U3FnTzZKdXNUY3dzRzdiaEh3QkhQZXR5YjZINUJVd1NFeUZ4S3l0RXVEMlhlREkK";
const SIG_GOOD: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTazRtTXp0U3FnTzMwQTRrTVcyeHphNkZxaGJiK3VtSUdMaTR1L0xMWlpZZG9Cc2gzaTM2M0dxVzNZUGNwbWJJQTU4V1RuVTBWalhJclQ3YlpxWUUwbWl0T0NEeFJjT2d3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTgzMzkwCWZpbGU6YS5iaW4KVlVQeGZWaDlsd2l4Q0F2aGJ4OHZlcEJta1BGczYvcUVMbHBUejhRYjczeHM3TEtOVElCUkVDeWRQb0grdkJYVDRDVXZJZ2U4eG1Md1pnSGF6bjdRQ2c9PQo=";
const SIG_FOR_OTHER_BYTES: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTazRtTXp0U3FnTzMwMUxVTG1IWGRYR2JTUUlPRVFITnhTKzZXZjFBdENZTmQvSUhQNHhNZnVDWjZMM3dEd1ZicEx4Nm9qVThMa0dvZzhjc1RWaGNvb2FFbnREYnkwa1EwPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTgzMzkwCWZpbGU6Yi5iaW4KN0tBN0NFSEE2bEs5SDgyUE9FOVBWNjRHVFE3Ri9TNk5Jd1RoYm0rTHBVSng5SGh1WWMwNFlTL0trbE1tVVhlRVhFc1lZQlQ5NXh1dDFMeklHdXdZQ2c9PQo=";
const PAYLOAD: &[u8] = b"Personnel PLM updater unit test payload v1";

struct LocalUpdateServer {
    base_url: String,
    stop: Arc<AtomicBool>,
    package_hits: Arc<AtomicUsize>,
    handle: Option<JoinHandle<()>>,
}

impl LocalUpdateServer {
    fn start(signature: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind local test server");
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let stop = Arc::new(AtomicBool::new(false));
        let package_hits = Arc::new(AtomicUsize::new(0));
        let stop_t = Arc::clone(&stop);
        let package_hits_t = Arc::clone(&package_hits);
        let base_url_t = base_url.clone();
        let signature = signature.to_string();

        let handle = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(60);
            while !stop_t.load(Ordering::SeqCst) && Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        let mut buf = [0u8; 2048];
                        let n = stream.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]).to_string();
                        let path = req.split_whitespace().nth(1).unwrap_or("").to_string();
                        let (body, content_type) = if path.starts_with("/latest.json") {
                            let body = format!(
                                "{{\"version\":\"1.4.200\",\"notes\":\"notes line\",\"pub_date\":\"2026-12-25T00:00:00Z\",\"platforms\":{{\"windows-x86_64\":{{\"signature\":\"{}\",\"url\":\"{}/update.bin\"}}}}}}",
                                signature, base_url_t
                            );
                            (body.into_bytes(), "application/json")
                        } else {
                            package_hits_t.fetch_add(1, Ordering::SeqCst);
                            (PAYLOAD.to_vec(), "application/octet-stream")
                        };
                        let header = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            content_type,
                            body.len()
                        );
                        let _ = stream.write_all(header.as_bytes());
                        let _ = stream.write_all(&body);
                        let _ = stream.flush();
                        drop(stream);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            base_url,
            stop,
            package_hits,
            handle: Some(handle),
        }
    }
}

impl Drop for LocalUpdateServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn mock_updater_app(server: &LocalUpdateServer) -> tauri::App<tauri::test::MockRuntime> {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".to_string(), serde_json::json!({
            "pubkey": TEST_PUBKEY,
            "endpoints": [format!("{}/latest.json", server.base_url)],
            "dangerousInsecureTransportProtocol": true,
        }));
    tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .expect("build mock app")
}

#[test]
fn updater_check_and_download_verify_real_minisign_signature_over_http() {
    tauri::async_runtime::block_on(async {
        let server = LocalUpdateServer::start(SIG_GOOD);
        let app = mock_updater_app(&server);
        let updater = app
            .updater_builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("build updater");

        let checked = updater.check().await.expect("check ok").expect("update available");
        assert_eq!(checked.version, "1.4.200");
        assert_eq!(checked.body.as_deref(), Some("notes line"));
        assert_eq!(server.package_hits.load(Ordering::SeqCst), 0, "check 阶段只读取清单");

        let chunks = Arc::new(AtomicUsize::new(0));
        let chunks_cb = Arc::clone(&chunks);
        let bytes = checked
            .download(
                move |len, _total| {
                    if len > 0 {
                        chunks_cb.fetch_add(1, Ordering::SeqCst);
                    }
                },
                || {},
            )
            .await
            .expect("download and signature verify ok");

        assert_eq!(bytes.as_slice(), PAYLOAD);
        assert!(chunks.load(Ordering::SeqCst) >= 1, "下载回调收到分块进度");
        assert_eq!(server.package_hits.load(Ordering::SeqCst), 1);
    });
}

#[test]
fn updater_rejects_valid_format_signature_for_different_bytes() {
    tauri::async_runtime::block_on(async {
        let server = LocalUpdateServer::start(SIG_FOR_OTHER_BYTES);
        let app = mock_updater_app(&server);
        let updater = app
            .updater_builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("build updater");

        let checked = updater.check().await.expect("check ok").expect("update available");
        let download_result = checked.download(|_, _| {}, || {}).await;
        assert!(download_result.is_err(), "内容不匹配的签名必须拒绝安装包字节");
        assert!(server.package_hits.load(Ordering::SeqCst) >= 1);
    });
}

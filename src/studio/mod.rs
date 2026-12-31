//! Loopback-only transport. All client assets are compiled into the executable.
mod api;
mod art;
mod augments;

use serde_json::json;
use std::{io::Read, panic::AssertUnwindSafe, sync::Arc};
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_BYTES: usize = 128 * 1024;
const PREFIX: &str = "/api/v1/";
const JSON: &str = "application/json; charset=utf-8";
const HTML: &str = "text/html; charset=utf-8";

fn page() -> String {
    include_str!("../../web/index.html")
        .replace(
            "/*__THEME__*/",
            concat!(
                include_str!("../../web/theme.css"),
                "\n",
                include_str!("../../web/round-view.css"),
                "\n",
                include_str!("../../web/icon-picker.css"),
                "\n",
                include_str!("../../web/opening-choices.css")
            ),
        )
        .replace("/*__PORTRAITS__*/", art::bundled_portraits_json())
        .replace(
            "/*__MODULES__*/",
            &[
                include_str!("../../web/labels_zh.js"),
                include_str!("../../web/icon-catalog.mjs"),
                include_str!("../../web/icons.mjs"),
                include_str!("../../web/icon-picker.mjs"),
                include_str!("../../web/shared.js"),
                include_str!("../../web/vision.mjs"),
                include_str!("../../web/opening-labels.mjs"),
                include_str!("../../web/opening-choices.mjs"),
                include_str!("../../web/round-example.mjs"),
                include_str!("../../web/round-grid.mjs"),
                include_str!("../../web/round-data.mjs"),
                include_str!("../../web/editor.js"),
                include_str!("../../web/timed.js"),
                include_str!("../../web/timeline.mjs"),
                include_str!("../../web/replay.mjs"),
                include_str!("../../web/playback.js"),
                include_str!("../../web/linked.js"),
                include_str!("../../web/media-drop.mjs"),
                include_str!("../../web/studies.js"),
                include_str!("../../web/labels.js"),
                include_str!("../../web/capture.js"),
                include_str!("../../web/trace.mjs"),
                include_str!("../../web/sampling.js"),
                include_str!("../../web/health.js"),
                include_str!("../../web/optimize.js"),
                include_str!("../../web/audit.js"),
                include_str!("../../web/round-view.js"),
                include_str!("../../web/app.js"),
            ]
            .join("\n"),
        )
}

// Keep the converter independent from the API bootstrap. The offline builder
// in tools/build_grid_converter.mjs assembles the same inline resources.
fn grid_page() -> String {
    let catalog = &jcc_s19_sim::catalog::CATALOG;
    let labels = json!({
        "heroes": catalog.heroes.iter().map(|h| (h.id, &h.name)).collect::<Vec<_>>(),
        "items": catalog.items.iter().map(|p| p.id).collect::<Vec<_>>()
    });
    include_str!("../../web/grid-converter.html")
        .replace(
            "/*__THEME__*/",
            concat!(
                include_str!("../../web/grid-converter.css"),
                "\n",
                include_str!("../../web/icon-picker.css"),
                "\n",
                include_str!("../../web/opening-choices.css")
            ),
        )
        .replace(
            "/*__CATALOG__*/",
            &labels.to_string().replace('<', "\\u003c"),
        )
        .replace("/*__PORTRAITS__*/", art::bundled_portraits_json())
        .replace(
            "/*__MODULES__*/",
            &[
                include_str!("../../web/icon-catalog.mjs"),
                include_str!("../../web/icons.mjs"),
                include_str!("../../web/icon-picker.mjs"),
                include_str!("../../web/vision.mjs"),
                include_str!("../../web/opening-labels.mjs"),
                include_str!("../../web/opening-choices.mjs"),
                include_str!("../../web/round-example.mjs"),
                include_str!("../../web/round-grid.mjs"),
                include_str!("../../web/round-data.mjs"),
                include_str!("../../web/grid-video.mjs"),
                include_str!("../../web/grid-portraits.mjs"),
                include_str!("../../web/grid-animation.mjs"),
                include_str!("../../web/grid-gif.mjs"),
                include_str!("../../web/grid-converter.js"),
            ]
            .join("\n"),
        )
}

static GRID_PAGE: std::sync::LazyLock<Vec<u8>> =
    std::sync::LazyLock::new(|| grid_page().into_bytes());

struct Assets {
    port: u16,
    page: Vec<u8>,
    bootstrap: Vec<u8>,
}
struct Reply(u16, &'static str, Vec<u8>);
fn error(status: u16, message: &str) -> Reply {
    Reply(
        status,
        JSON,
        json!({"error":message}).to_string().into_bytes(),
    )
}
fn header<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str())
}
fn handle(req: &mut Request, assets: &Assets) -> Reply {
    let host = header(req, "Host").unwrap_or_default();
    let allowed = ["127.0.0.1", "localhost"].iter().any(|name| {
        host == format!("{name}:{}", assets.port) || (assets.port == 80 && host == *name)
    });
    if !allowed || header(req, "Origin").is_some_and(|origin| origin != format!("http://{host}")) {
        return error(403, "工作台只接受本机同源请求");
    }
    let url = req.url().split('?').next().unwrap_or_default();
    match (req.method(), url) {
        (Method::Get | Method::Head, "/") => return Reply(200, HTML, assets.page.clone()),
        (Method::Get | Method::Head, "/grid" | "/grid.html") => {
            return Reply(200, HTML, GRID_PAGE.clone())
        }
        (Method::Get | Method::Head, "/api/v1/bootstrap") => {
            return Reply(200, JSON, assets.bootstrap.clone())
        }
        (Method::Get | Method::Head, "/favicon.ico") => return Reply(204, "image/x-icon", vec![]),
        (_, "/" | "/grid" | "/grid.html" | "/api/v1/bootstrap") => {
            return error(405, "此资源仅支持 GET")
        }
        _ => {}
    }
    let Some(&command) = api::COMMANDS
        .iter()
        .find(|&&c| url.strip_prefix(PREFIX) == Some(c))
    else {
        return error(404, "没有这个接口");
    };
    if req.method() != &Method::Post {
        return error(405, "计算接口仅支持 POST");
    }
    if !header(req, "Content-Type").is_some_and(|v| {
        v.split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .eq_ignore_ascii_case("application/json")
    }) {
        return error(415, "请使用 application/json");
    }
    if req.body_length().is_some_and(|length| length > MAX_BYTES) {
        return error(413, "输入超过 128 KiB");
    }
    let mut data = Vec::new();
    if req
        .as_reader()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut data)
        .is_err()
    {
        return error(400, "无法读取请求");
    }
    if data.len() > MAX_BYTES {
        return error(413, "输入超过 128 KiB");
    }
    match api::dispatch(command, &data) {
        Ok(bytes) => Reply(200, JSON, bytes),
        Err(e) => error(422, &e),
    }
}

fn service(server: &Server, assets: &Assets) {
    for mut req in server.incoming_requests() {
        let Reply(status, mime, body) =
            std::panic::catch_unwind(AssertUnwindSafe(|| handle(&mut req, assets)))
                .unwrap_or_else(|_| error(500, "本次计算异常，请检查阵容和规则设置"));
        let mut response = Response::from_data(body).with_status_code(status);
        for (key,value) in [
            ("Content-Type",mime),
            ("Cache-Control","no-store"),
            ("X-Content-Type-Options","nosniff"),
            ("Referrer-Policy","no-referrer"),
            ("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; media-src blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"),
        ] {
            response.add_header(Header::from_bytes(key,value).expect("static header"));
        }
        let _ = req.respond(response);
    }
}

pub fn serve(port: u16) -> Result<(), String> {
    let server = Arc::new(
        Server::http(("127.0.0.1", port))
            .map_err(|e| format!("本地端口 {port} 启动失败，可指定其他端口。{e}"))?,
    );
    let port = server.server_addr().to_ip().ok_or("本地地址不可用")?.port();
    let assets = Arc::new(Assets {
        port,
        page: page().into_bytes(),
        bootstrap: api::bootstrap()?,
    });
    eprintln!("AlphaJCC   http://127.0.0.1:{port}/   Ctrl+C 停止");
    // Keep the number of concurrent CPU-heavy studies bounded.
    std::thread::scope(|scope| {
        for _ in 0..3 {
            scope.spawn(|| service(&server, &assets));
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests;

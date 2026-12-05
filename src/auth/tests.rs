use axum::{
    body::{Body, to_bytes},
    http::request::Builder,
};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

use super::*;
use crate::{radio::Radio, router};

const PASSWORD: &str = "test station password";
const PUBLIC: &str = "198.51.100.10:54321";

fn app(password: Option<&str>) -> Router {
    router(
        Arc::new(Radio::new(CancellationToken::new())),
        Auth::new(password),
    )
}

fn request(peer: &str, method: Method, uri: &str) -> Builder {
    Request::builder()
        .extension(ConnectInfo(peer.parse::<SocketAddr>().unwrap()))
        .method(method)
        .uri(uri)
}

async fn send(app: &Router, request: Builder, body: impl Into<Body>) -> Response {
    app.clone()
        .oneshot(request.body(body.into()).unwrap())
        .await
        .unwrap()
}

async fn text(response: Response) -> String {
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    String::from_utf8(bytes.to_vec()).unwrap()
}

fn json_login(peer: &str) -> Builder {
    request(peer, Method::POST, LOGIN_PATH).header(header::CONTENT_TYPE, "application/json")
}

fn form_login() -> Builder {
    request(PUBLIC, Method::POST, LOGIN_PATH)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
}

fn session_cookie(response: &Response) -> &str {
    response.headers()[header::SET_COOKIE].to_str().unwrap()
}

#[test]
fn classifies_normalized_socket_ips() {
    for address in [
        "127.0.0.1",
        "127.255.255.254",
        "10.0.0.1",
        "172.16.0.1",
        "172.31.255.254",
        "192.168.20.1",
        "100.64.0.1",
        "100.127.255.254",
        "::1",
        "fc00::1",
        "fd00::1",
        "fd7a:115c:a1e0::1",
        "fe80::1",
        "febf::1",
        "::ffff:127.0.0.1",
        "::ffff:192.168.20.1",
        "::ffff:100.64.0.1",
    ] {
        assert!(!is_public_ip(address.parse().unwrap()), "{address}");
    }
    for address in [
        "8.8.8.8",
        "172.15.255.254",
        "172.32.0.1",
        "192.169.0.1",
        "100.63.255.254",
        "100.128.0.1",
        "169.254.0.1",
        "::",
        "fec0::1",
        "2001:4860:4860::8888",
        "::ffff:8.8.8.8",
    ] {
        assert!(is_public_ip(address.parse().unwrap()), "{address}");
    }
}

#[tokio::test]
async fn trusted_peers_can_use_the_player_without_a_configured_password() {
    let app = app(None);
    for peer in [
        "127.0.0.1:1234",
        "192.168.1.12:1234",
        "[::ffff:100.64.0.1]:1234",
        "[fd7a:115c:a1e0::1]:1234",
    ] {
        let index = send(&app, request(peer, Method::GET, "/"), Body::empty()).await;
        assert_eq!(index.status(), StatusCode::OK);
        let index = text(index).await;
        assert!(index.contains("/player.js"));
        assert!(!index.contains("Sign out"));

        let status = send(
            &app,
            request(peer, Method::GET, "/api/status"),
            Body::empty(),
        )
        .await;
        assert_eq!(status.status(), StatusCode::OK);
        assert!(
            serde_json::from_str::<serde_json::Value>(&text(status).await).unwrap()["station"]
                .is_null()
        );
    }
}

#[tokio::test]
async fn public_peers_only_receive_the_gate_and_its_assets() {
    let app = app(Some(PASSWORD));
    for path in ["/", "/another/page"] {
        let response = send(&app, request(PUBLIC, Method::GET, path), Body::empty()).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        let page = text(response).await;
        assert!(page.contains("Sign in to<br>TuneAmp"));
        assert!(page.contains(r#"action="/api/auth/login""#));
        assert!(page.contains("/style.css"));
        assert!(!page.contains("/player.js"));
    }

    for path in ["/style.css", "/city.webp"] {
        let response = send(&app, request(PUBLIC, Method::GET, path), Body::empty()).await;
        assert_eq!(response.status(), StatusCode::OK);
    }

    for path in [
        "/api/status",
        "/api/stream/1",
        "/api/other",
        "/api/auth/logout",
        LOGIN_PATH,
    ] {
        let spoofed = request(PUBLIC, Method::GET, path)
            .header("x-forwarded-for", "127.0.0.1")
            .header("x-real-ip", "100.64.0.1")
            .header("forwarded", "for=192.168.0.1");
        let response = send(&app, spoofed, Body::empty()).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
        assert!(text(response).await.contains("Sign in to access TuneAmp."));
    }

    for path in ["/player.js", "/stream/1"] {
        let response = send(&app, request(PUBLIC, Method::GET, path), Body::empty()).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    let response = send(
        &app,
        request(PUBLIC, Method::POST, "/api/station")
            .header(header::CONTENT_TYPE, "application/json"),
        r#"{"genre":"Dark Ambient"}"#,
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn public_requests_fail_closed_without_a_password() {
    for password in [None, Some("")] {
        let app = app(password);
        for path in ["/", "/style.css", "/city.webp", "/api/status", "/stream/1"] {
            let response = send(&app, request(PUBLIC, Method::GET, path), Body::empty()).await;
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        }
        let response = send(&app, json_login(PUBLIC), r#"{"password":""}"#).await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(!response.headers().contains_key(header::SET_COOKIE));
    }
}

#[tokio::test]
async fn wrong_passwords_are_rate_limited_per_normalized_peer() {
    let app = app(Some(PASSWORD));
    for _ in 0..MAX_FAILURES {
        let response = send(&app, form_login(), "password=incorrect").await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert!(!response.headers().contains_key(header::SET_COOKIE));
        let page = text(response).await;
        assert!(page.contains("Sign in to<br>TuneAmp"));
        assert!(page.contains(INCORRECT_PASSWORD));
    }

    let response = send(&app, form_login(), "password=incorrect").await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(response.headers()[header::RETRY_AFTER], "60");
    assert!(text(response).await.contains(TOO_MANY_ATTEMPTS));

    let mapped =
        json_login("[::ffff:198.51.100.10]:3210").header("x-forwarded-for", "198.51.100.99");
    let response = send(&app, mapped, json!({ "password": PASSWORD }).to_string()).await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let response = send(
        &app,
        json_login("198.51.100.99:3210"),
        r#"{"password":"incorrect"}"#,
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
}

#[test]
fn login_window_expires_and_success_resets_failures() {
    let auth = Auth::new(Some(PASSWORD));
    let credentials = auth.credentials.as_ref().unwrap();
    let ip = "198.51.100.10".parse().unwrap();
    let start = Instant::now();
    for _ in 0..MAX_FAILURES {
        assert_eq!(
            auth.authenticate(credentials, ip, "incorrect", start),
            Err((StatusCode::UNAUTHORIZED, INCORRECT_PASSWORD))
        );
    }
    assert_eq!(
        auth.authenticate(
            credentials,
            ip,
            PASSWORD,
            start + ATTEMPT_WINDOW - Duration::from_secs(1)
        ),
        Err((StatusCode::TOO_MANY_REQUESTS, TOO_MANY_ATTEMPTS))
    );
    let next_window = start + ATTEMPT_WINDOW;
    for _ in 0..MAX_FAILURES - 1 {
        assert!(
            auth.authenticate(credentials, ip, "incorrect", next_window)
                .is_err()
        );
    }
    assert!(
        auth.authenticate(credentials, ip, PASSWORD, next_window)
            .is_ok()
    );
    for _ in 0..MAX_FAILURES {
        assert_eq!(
            auth.authenticate(credentials, ip, "incorrect", next_window),
            Err((StatusCode::UNAUTHORIZED, INCORRECT_PASSWORD))
        );
    }
}

#[tokio::test]
async fn signed_cookie_opens_the_player_api_and_stream() {
    let app = app(Some(PASSWORD));
    let login = send(
        &app,
        json_login(PUBLIC),
        json!({ "password": PASSWORD }).to_string(),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
    let cookie = session_cookie(&login);
    for attr in ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000"] {
        assert!(cookie.contains(attr), "{cookie}");
    }
    assert!(!cookie.contains("Secure"));
    let cookie = cookie.split(';').next().unwrap();

    for path in ["/", "/api/status", "/player.js"] {
        let response = send(
            &app,
            request(PUBLIC, Method::GET, path).header(header::COOKIE, cookie),
            Body::empty(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        if path == "/" {
            let index = text(response).await;
            assert!(index.contains("/player.js"));
            assert!(index.contains("Sign out"));
        }
    }

    let station = send(
        &app,
        request(PUBLIC, Method::POST, "/api/station")
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, "application/json"),
        r#"{"genre":"Dark Ambient"}"#,
    )
    .await;
    assert_eq!(station.status(), StatusCode::ACCEPTED);
    let parsed: serde_json::Value = serde_json::from_str(&text(station).await).unwrap();
    let stream_path = format!("/api/stream/{}", parsed["station"]["id"]);
    let stream = send(
        &app,
        request(PUBLIC, Method::GET, &stream_path).header(header::COOKIE, cookie),
        Body::empty(),
    )
    .await;
    assert_eq!(stream.status(), StatusCode::OK);
    assert_eq!(stream.headers()[header::CONTENT_TYPE], "audio/mpeg");

    let logout = send(
        &app,
        request(PUBLIC, Method::POST, "/api/auth/logout").header(header::COOKIE, cookie),
        Body::empty(),
    )
    .await;
    assert_eq!(logout.status(), StatusCode::SEE_OTHER);
    assert_eq!(logout.headers()[header::LOCATION], "/");
    assert!(session_cookie(&logout).starts_with("tuneamp_session=; Max-Age=0;"));
}

#[tokio::test]
async fn session_survives_restart_but_not_tampering_expiry_or_password_changes() {
    let first = app(Some(PASSWORD));
    let login = send(
        &first,
        form_login().header("x-forwarded-proto", "https"),
        "password=test+station+password",
    )
    .await;
    assert_eq!(login.status(), StatusCode::SEE_OTHER);
    assert_eq!(login.headers()[header::LOCATION], "/");
    assert!(session_cookie(&login).ends_with("; Secure"));
    let cookie = session_cookie(&login).split(';').next().unwrap();

    let restarted = app(Some(PASSWORD));
    let status =
        |cookie: &str| request(PUBLIC, Method::GET, "/api/status").header(header::COOKIE, cookie);
    let response = send(&restarted, status(cookie), Body::empty()).await;
    assert_eq!(response.status(), StatusCode::OK);

    let (expiry, signature) = cookie.split_once('.').unwrap();
    let replacement = if signature.starts_with('A') { 'B' } else { 'A' };
    let tampered = format!("{expiry}.{replacement}{}", &signature[1..]);
    let expired = format!(
        "{COOKIE_NAME}={}",
        Credentials::new(PASSWORD).sign_session(unix_seconds() - 1)
    );
    for cookie in [tampered, expired] {
        let response = send(&restarted, status(&cookie), Body::empty()).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    let changed = app(Some("rotated password"));
    let response = send(&changed, status(cookie), Body::empty()).await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn city_3d_assets_require_auth_for_public_peers_and_serve_for_trusted() {
    let app = app(Some(PASSWORD));
    for path in [
        "/city.js",
        "/city-traffic.mjs",
        "/vendor/three.module.min.js",
    ] {
        let trusted = send(
            &app,
            request("127.0.0.1:1234", Method::GET, path),
            Body::empty(),
        )
        .await;
        assert_eq!(trusted.status(), StatusCode::OK, "trusted GET {path}");
        assert_eq!(
            trusted.headers()[header::CONTENT_TYPE],
            "text/javascript; charset=utf-8"
        );

        let public = send(&app, request(PUBLIC, Method::GET, path), Body::empty()).await;
        assert_eq!(
            public.status(),
            StatusCode::UNAUTHORIZED,
            "public GET {path}"
        );
    }

    let login = send(
        &app,
        json_login(PUBLIC),
        format!(r#"{{"password":"{PASSWORD}"}}"#),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
    let cookie = session_cookie(&login).split(';').next().unwrap();

    for path in [
        "/city.js",
        "/city-traffic.mjs",
        "/vendor/three.module.min.js",
    ] {
        let authed = send(
            &app,
            request(PUBLIC, Method::GET, path).header(header::COOKIE, cookie),
            Body::empty(),
        )
        .await;
        assert_eq!(authed.status(), StatusCode::OK, "authed GET {path}");
        assert_eq!(
            authed.headers()[header::CONTENT_TYPE],
            "text/javascript; charset=utf-8"
        );
    }
}

#[tokio::test]
async fn levels_sse_requires_auth_for_public_peers_and_streams_for_trusted_and_authed() {
    let radio = Arc::new(Radio::new(CancellationToken::new()));
    radio.tune(
        "Blade Runner Synthwave".to_owned(),
        false,
        crate::radio::LyricLanguage::English,
        None,
        crate::dj::Settings::default(),
    );
    let station_id = radio.station().unwrap().id;
    let path = format!("/api/levels/{station_id}");
    let app = router(radio, Auth::new(Some(PASSWORD)));

    let public = send(&app, request(PUBLIC, Method::GET, &path), Body::empty()).await;
    assert_eq!(public.status(), StatusCode::UNAUTHORIZED);

    let trusted = send(
        &app,
        request("127.0.0.1:1234", Method::GET, &path),
        Body::empty(),
    )
    .await;
    assert_eq!(trusted.status(), StatusCode::OK);
    assert!(
        trusted.headers()[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .starts_with("text/event-stream")
    );

    let login = send(
        &app,
        json_login(PUBLIC),
        format!(r#"{{"password":"{PASSWORD}"}}"#),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
    let cookie = session_cookie(&login).split(';').next().unwrap();

    let authed = send(
        &app,
        request(PUBLIC, Method::GET, &path).header(header::COOKIE, cookie),
        Body::empty(),
    )
    .await;
    assert_eq!(authed.status(), StatusCode::OK);
    assert!(
        authed.headers()[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .starts_with("text/event-stream")
    );
}

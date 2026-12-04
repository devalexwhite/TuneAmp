use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    Form, Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, FromRequest, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{Html, IntoResponse, Redirect, Response},
    routing::post,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

const LOGIN_PATH: &str = "/api/auth/login";
const COOKIE_NAME: &str = "tuneamp_session";
const SESSION_SECONDS: u64 = 30 * 24 * 60 * 60;
const MAX_FAILURES: u8 = 5;
const ATTEMPT_WINDOW: Duration = Duration::from_secs(60);
const MAX_TRACKED_IPS: usize = 16_384;
const UNAVAILABLE: &str = "Public access is unavailable.";
const INCORRECT_PASSWORD: &str = "Incorrect password. Try again.";
const TOO_MANY_ATTEMPTS: &str = "Too many attempts. Wait a minute and try again.";

type HmacSha256 = Hmac<Sha256>;

pub struct Auth {
    credentials: Option<Credentials>,
    rate_limiter: Mutex<RateLimiter>,
}

impl Auth {
    pub fn new(password: Option<&str>) -> Arc<Self> {
        Arc::new(Self {
            credentials: password
                .filter(|password| !password.is_empty())
                .map(Credentials::new),
            rate_limiter: Mutex::default(),
        })
    }

    fn authenticate(
        &self,
        credentials: &Credentials,
        ip: IpAddr,
        password: &str,
        now: Instant,
    ) -> Result<(), (StatusCode, &'static str)> {
        let mut limiter = self
            .rate_limiter
            .lock()
            .expect("login rate limiter poisoned");
        if limiter.next_cleanup.is_none_or(|cleanup| now >= cleanup) {
            limiter.failures.retain(|_, window| now < window.expires);
            limiter.next_cleanup = Some(now + Duration::from_secs(1));
        }
        let failures = &mut limiter.failures;
        let ip = ip.to_canonical();
        if let Some(window) = failures.get(&ip) {
            if now >= window.expires {
                failures.remove(&ip);
            } else if window.count >= MAX_FAILURES {
                return Err((StatusCode::TOO_MANY_REQUESTS, TOO_MANY_ATTEMPTS));
            }
        }

        if failures.len() >= MAX_TRACKED_IPS && !failures.contains_key(&ip) {
            return Err((StatusCode::TOO_MANY_REQUESTS, TOO_MANY_ATTEMPTS));
        }
        if credentials.matches(password) {
            failures.remove(&ip);
            return Ok(());
        }
        failures
            .entry(ip)
            .or_insert(FailureWindow {
                count: 0,
                expires: now + ATTEMPT_WINDOW,
            })
            .count += 1;
        Err((StatusCode::UNAUTHORIZED, INCORRECT_PASSWORD))
    }
}

#[derive(Default)]
struct RateLimiter {
    failures: HashMap<IpAddr, FailureWindow>,
    next_cleanup: Option<Instant>,
}

struct FailureWindow {
    count: u8,
    expires: Instant,
}

struct Credentials {
    password_digest: [u8; 32],
    signing_key: [u8; 32],
}

impl Credentials {
    fn new(password: &str) -> Self {
        let mut mac = HmacSha256::new_from_slice(password.as_bytes()).expect("HMAC key");
        mac.update(b"TuneAmp session signing key v1");
        Self {
            password_digest: Sha256::digest(password.as_bytes()).into(),
            signing_key: mac.finalize().into_bytes().into(),
        }
    }

    fn matches(&self, password: &str) -> bool {
        let digest: [u8; 32] = Sha256::digest(password.as_bytes()).into();
        bool::from(self.password_digest.ct_eq(&digest))
    }

    fn session_mac(&self, expires: &str) -> HmacSha256 {
        let mut mac = HmacSha256::new_from_slice(&self.signing_key).expect("HMAC key");
        mac.update(expires.as_bytes());
        mac
    }

    fn sign_session(&self, expires: u64) -> String {
        let expires = expires.to_string();
        let signature = URL_SAFE_NO_PAD.encode(self.session_mac(&expires).finalize().into_bytes());
        format!("{expires}.{signature}")
    }

    fn valid_session(&self, token: &str, now: u64) -> bool {
        let Some((expires, signature)) = token.split_once('.') else {
            return false;
        };
        let mut bytes = [0; 32];
        expires.parse::<u64>().is_ok_and(|expiry| expiry > now)
            && URL_SAFE_NO_PAD.decode_slice(signature, &mut bytes) == Ok(bytes.len())
            && self.session_mac(expires).verify_slice(&bytes).is_ok()
    }
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => {
            let [first, second, ..] = ip.octets();
            !(ip.is_loopback() || ip.is_private() || (first == 100 && (64..128).contains(&second)))
        }
        // The Tailscale IPv6 prefix is inside the unique-local range.
        IpAddr::V6(ip) => !(ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()),
    }
}

pub fn routes(auth: Arc<Auth>) -> Router {
    Router::new()
        .route(LOGIN_PATH, post(login).layer(DefaultBodyLimit::max(4096)))
        .route("/api/auth/logout", post(logout))
        .with_state(auth)
}

pub async fn gate(
    State(auth): State<Arc<Auth>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
    next: Next,
) -> Response {
    let mut response = if is_public_ip(peer.ip()) {
        match &auth.credentials {
            Some(credentials) => public_request(credentials, request, next).await,
            None if is_api(request.uri().path()) => {
                json_error(StatusCode::SERVICE_UNAVAILABLE, UNAVAILABLE)
            }
            None => (StatusCode::SERVICE_UNAVAILABLE, UNAVAILABLE).into_response(),
        }
    } else {
        next.run(request).await
    };
    response
        .headers_mut()
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("private, no-store"));
    response
}

async fn public_request(credentials: &Credentials, request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let reading = matches!(*request.method(), Method::GET | Method::HEAD);
    if (reading && matches!(path, "/style.css" | "/city.webp"))
        || (request.method() == Method::POST && path == LOGIN_PATH)
        || cookie_token(request.headers())
            .is_some_and(|token| credentials.valid_session(token, unix_seconds()))
    {
        next.run(request).await
    } else if is_api(path) {
        json_error(StatusCode::UNAUTHORIZED, "Sign in to access TuneAmp.")
    } else if reading
        && !matches!(
            path,
            "/player.js"
                | "/city.js"
                | "/city-traffic.mjs"
                | "/vendor/three.module.min.js"
                | "/stream"
        )
        && !path.starts_with("/stream/")
    {
        login_page(StatusCode::OK, None)
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

fn is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

fn cookie_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|header| header.to_str().ok())
        .flat_map(|header| header.split(';'))
        .filter_map(|cookie| cookie.trim().split_once('='))
        .find_map(|(name, value)| (name == COOKIE_NAME).then_some(value))
}

fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn is_https(request: &Request) -> bool {
    request.uri().scheme_str() == Some("https")
        || request
            .headers()
            .get("x-forwarded-proto")
            .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"https"))
}

fn set_cookie(response: &mut Response, value: &str, max_age: u64, secure: bool) {
    let secure = if secure { "; Secure" } else { "" };
    let cookie =
        format!("{COOKIE_NAME}={value}; Max-Age={max_age}; Path=/; HttpOnly; SameSite=Lax{secure}");
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).expect("valid session cookie"),
    );
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

fn login_page(status: StatusCode, error: Option<&str>) -> Response {
    let page = include_str!("../web/login.html");
    let page = match error {
        Some(message) => Html(page.replace(
            "<!-- login error -->",
            &format!(r#"<p class="auth-error" role="alert">{message}</p>"#),
        ))
        .into_response(),
        None => Html(page).into_response(),
    };
    (
        status,
        [(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
        )],
        page,
    )
        .into_response()
}

#[derive(Deserialize)]
struct LoginRequest {
    password: String,
}

async fn login(
    State(auth): State<Arc<Auth>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
) -> Response {
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let json = content_type
        .split(';')
        .next()
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"));
    let error = |status, message| {
        if json {
            json_error(status, message)
        } else {
            login_page(status, Some(message))
        }
    };
    let Some(credentials) = &auth.credentials else {
        return error(StatusCode::SERVICE_UNAVAILABLE, UNAVAILABLE);
    };

    let secure = is_https(&request);
    let password = if json {
        Json::<LoginRequest>::from_request(request, &())
            .await
            .map(|Json(input)| input.password)
            .map_err(|rejection| rejection.status())
    } else {
        Form::<LoginRequest>::from_request(request, &())
            .await
            .map(|Form(input)| input.password)
            .map_err(|rejection| rejection.status())
    };
    let password = match password {
        Ok(password) => password,
        Err(status) => return error(status, "Submit a password to sign in."),
    };
    if let Err((status, message)) =
        auth.authenticate(credentials, peer.ip(), &password, Instant::now())
    {
        let mut response = error(status, message);
        if status == StatusCode::TOO_MANY_REQUESTS {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
        }
        return response;
    }

    let mut response = if json {
        Json(json!({ "ok": true })).into_response()
    } else {
        Redirect::to("/").into_response()
    };
    let token = credentials.sign_session(unix_seconds() + SESSION_SECONDS);
    set_cookie(&mut response, &token, SESSION_SECONDS, secure);
    response
}

async fn logout(request: Request) -> Response {
    let mut response = Redirect::to("/").into_response();
    set_cookie(&mut response, "", 0, is_https(&request));
    response
}

#[cfg(test)]
mod tests;

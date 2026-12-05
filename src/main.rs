mod audio;
mod auth;
mod dj;
mod inference;
mod radio;

use std::{
    convert::Infallible,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State},
    http::{StatusCode, header},
    middleware,
    response::{
        Html, IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use tokio::{net::TcpListener, signal};
use tokio_util::sync::CancellationToken;

use crate::{
    inference::WorkerConfig,
    radio::{ListenError, LyricLanguage, Radio, Status},
};

const DEFAULT_PORT: u16 = 7842;
const DEFAULT_IDLE_UNLOAD_SECS: u64 = 300;
const MAX_GENRE_CHARS: usize = 160;
const MAX_THEME_CHARS: usize = 160;
const STREAM_HEADERS: [(header::HeaderName, &str); 3] = [
    (header::CONTENT_TYPE, "audio/mpeg"),
    (header::CACHE_CONTROL, "no-store, no-transform"),
    (header::ACCEPT_RANGES, "none"),
];

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt::init();
    let port = std::env::var("TUNEAMP_PORT")
        .ok()
        .filter(|value| !value.is_empty())
        .map(|value| value.parse().context("TUNEAMP_PORT must be a valid port"))
        .transpose()?
        .unwrap_or(DEFAULT_PORT);
    let idle_unload_secs = std::env::var("TUNEAMP_IDLE_UNLOAD_SECS")
        .ok()
        .filter(|value| !value.is_empty())
        .map(|value| {
            value
                .parse()
                .context("TUNEAMP_IDLE_UNLOAD_SECS must be a nonnegative integer")
        })
        .transpose()?
        .unwrap_or(DEFAULT_IDLE_UNLOAD_SECS);
    let worker_config = WorkerConfig {
        python: std::env::var_os("TUNEAMP_PYTHON")
            .unwrap_or_else(|| ".venv/bin/python".into())
            .into(),
        script: std::env::var_os("TUNEAMP_WORKER")
            .unwrap_or_else(|| "inference/worker.py".into())
            .into(),
    };
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
        .await
        .with_context(|| format!("unable to bind to 0.0.0.0:{port}"))?;
    let shutdown = CancellationToken::new();
    let radio = Arc::new(Radio::new(shutdown.clone()));
    let supervisor = tokio::spawn({
        let radio = radio.clone();
        async move {
            radio
                .supervise(worker_config, Duration::from_secs(idle_unload_secs))
                .await
        }
    });
    tracing::info!(address = %listener.local_addr()?, "TuneAmp listening");
    let auth = auth::Auth::new(std::env::var("TUNEAMP_PASSWORD").ok().as_deref());
    let app = router(radio, auth);
    let result = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown({
        let shutdown = shutdown.clone();
        async move {
            shutdown_signal().await;
            shutdown.cancel();
        }
    })
    .await;
    shutdown.cancel();
    supervisor.await?;
    result.context("HTTP server failed")
}

fn router(radio: Arc<Radio>, auth: Arc<auth::Auth>) -> Router {
    Router::new()
        .route("/", get(player))
        .route(
            "/style.css",
            get(|| async {
                asset(
                    "text/css; charset=utf-8",
                    include_bytes!("../web/style.css"),
                )
            }),
        )
        .route(
            "/player.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../web/player.js"),
                )
            }),
        )
        .route(
            "/city.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../web/city.js"),
                )
            }),
        )
        .route(
            "/city-traffic.mjs",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../web/city-traffic.mjs"),
                )
            }),
        )
        .route(
            "/vendor/three.module.min.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../web/vendor/three.module.min.js"),
                )
            }),
        )
        .route(
            "/city.webp",
            get(|| async { asset("image/webp", include_bytes!("../web/city.webp")) }),
        )
        .route("/api/status", get(status))
        .route(
            "/api/station",
            post(tune).layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/api/station/{station_id}/dj",
            put(set_dj).layer(DefaultBodyLimit::max(1024)),
        )
        .route("/api/stream/{station_id}", get(stream).head(stream_headers))
        .route("/api/levels/{station_id}", get(levels))
        .with_state(radio)
        .merge(auth::routes(auth.clone()))
        .layer(middleware::from_fn_with_state(auth, auth::gate))
}

async fn player(ConnectInfo(peer): ConnectInfo<SocketAddr>) -> Response {
    let page = include_str!("../web/index.html");
    if auth::is_public_ip(peer.ip()) {
        let logout = r#"<form action="/api/auth/logout" method="post"><button class="logout" type="submit">Sign out</button></form>"#;
        Html(page.replace("<!-- session controls -->", logout)).into_response()
    } else {
        Html(page).into_response()
    }
}

fn asset(content_type: &'static str, body: &'static [u8]) -> Response {
    ([(header::CONTENT_TYPE, content_type)], body).into_response()
}

async fn status(State(radio): State<Arc<Radio>>) -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "no-store")], Json(radio.status()))
}

#[derive(Default)]
enum RawLyricLanguage {
    #[default]
    Omitted,
    Value(serde_json::Value),
}

impl<'de> Deserialize<'de> for RawLyricLanguage {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        serde_json::Value::deserialize(deserializer).map(Self::Value)
    }
}

#[derive(Deserialize)]
struct TuneRequest {
    genre: String,
    #[serde(default)]
    vocals: bool,
    #[serde(default)]
    lyric_theme: Option<String>,
    #[serde(default)]
    lyric_language: RawLyricLanguage,
    #[serde(default)]
    radio_dj: bool,
    #[serde(default)]
    dj_frequency: dj::Frequency,
}

async fn tune(
    State(radio): State<Arc<Radio>>,
    Json(request): Json<TuneRequest>,
) -> Result<(StatusCode, Json<Status>), (StatusCode, &'static str)> {
    let genre = request.genre.trim();
    if genre.is_empty()
        || genre.chars().count() > MAX_GENRE_CHARS
        || genre.chars().any(char::is_control)
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Enter a genre or mood up to 160 characters.",
        ));
    }
    let lyric_theme = match request.lyric_theme {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > MAX_THEME_CHARS
                || trimmed.chars().any(char::is_control)
            {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "Enter a lyric theme up to 160 characters.",
                ));
            } else if request.vocals {
                Some(trimmed.to_owned())
            } else {
                None
            }
        }
        None => None,
    };
    let lyric_language = match request.lyric_language {
        RawLyricLanguage::Omitted => LyricLanguage::English,
        RawLyricLanguage::Value(serde_json::Value::String(raw)) => LyricLanguage::parse(&raw)
            .ok_or((
                StatusCode::BAD_REQUEST,
                "Lyric language must be english, chinese, or japanese.",
            ))?,
        RawLyricLanguage::Value(_) => {
            return Err((
                StatusCode::BAD_REQUEST,
                "Lyric language must be english, chinese, or japanese.",
            ));
        }
    };
    Ok((
        StatusCode::ACCEPTED,
        Json(radio.tune(
            genre.to_owned(),
            request.vocals,
            lyric_language,
            lyric_theme,
            dj::Settings {
                enabled: request.radio_dj,
                frequency: request.dj_frequency,
            },
        )),
    ))
}

#[derive(Deserialize)]
struct DjSetting {
    #[serde(default, deserialize_with = "deserialize_present")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_present")]
    frequency: Option<dj::Frequency>,
}

fn deserialize_present<'de, D, T>(deserializer: D) -> std::result::Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

async fn set_dj(
    State(radio): State<Arc<Radio>>,
    Path(id): Path<u64>,
    Json(setting): Json<DjSetting>,
) -> Result<Json<Status>, StatusCode> {
    if setting.enabled.is_none() && setting.frequency.is_none() {
        return Err(StatusCode::BAD_REQUEST);
    }
    radio
        .set_dj(id, setting.enabled, setting.frequency)
        .map(Json)
        .ok_or(StatusCode::NOT_FOUND)
}

#[derive(Default, Deserialize)]
struct ClientQuery {
    c: Option<String>,
}

fn sanitize_client_token(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim)
        .filter(|token| !token.is_empty() && token.len() <= 64)
}

async fn stream(
    State(radio): State<Arc<Radio>>,
    Path(station_id): Path<u64>,
    Query(query): Query<ClientQuery>,
) -> Result<Response, StatusCode> {
    let mut listener = radio.listen(station_id).map_err(|error| match error {
        ListenError::StationNotFound => StatusCode::NOT_FOUND,
        ListenError::StationUnavailable => StatusCode::SERVICE_UNAVAILABLE,
    })?;
    if let Some(token) = sanitize_client_token(query.c.as_deref()) {
        listener.station.record_listener_origin(token);
    }
    let body = async_stream::stream! {
        loop {
            tokio::select! {
                biased;
                _ = listener.station.cancelled.cancelled() => break,
                data = listener.audio.recv() => match data {
                    Ok(bytes) => yield Ok::<_, Infallible>(bytes),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
            }
        }
    };
    Ok((STREAM_HEADERS, Body::from_stream(body)).into_response())
}

async fn stream_headers(
    State(radio): State<Arc<Radio>>,
    Path(station_id): Path<u64>,
) -> Result<impl IntoResponse, StatusCode> {
    let station = radio
        .station()
        .filter(|station| station.id == station_id)
        .ok_or(StatusCode::NOT_FOUND)?;
    if station.cancelled.is_cancelled() {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    Ok(STREAM_HEADERS)
}

#[derive(Serialize)]
struct LevelsEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    origin_ms: Option<u64>,
    #[serde(flatten)]
    levels: audio::AudioLevels,
}

async fn levels(
    State(radio): State<Arc<Radio>>,
    Path(station_id): Path<u64>,
    Query(query): Query<ClientQuery>,
) -> Result<impl IntoResponse, StatusCode> {
    let station = radio
        .station()
        .filter(|station| station.id == station_id)
        .ok_or(StatusCode::NOT_FOUND)?;
    if station.cancelled.is_cancelled() {
        return Err(StatusCode::NOT_FOUND);
    }
    let token = sanitize_client_token(query.c.as_deref()).map(str::to_owned);
    let (origin_ms, buffered, mut rx) = station.levels_snapshot(token.as_deref());
    let stream = async_stream::stream! {
        let mut origin_sent = origin_ms.is_some();
        let mut last_emitted_ms = None;
        if buffered.is_empty() {
            let initial = *rx.borrow_and_update();
            last_emitted_ms = Some(initial.stream_ms);
            if let Ok(data) = serde_json::to_string(&LevelsEvent { origin_ms, levels: initial }) {
                yield Ok::<_, Infallible>(Event::default().data(data));
            }
        } else {
            let mut include_origin = origin_ms;
            for frame in buffered {
                last_emitted_ms = Some(frame.stream_ms);
                if let Ok(data) = serde_json::to_string(&LevelsEvent {
                    origin_ms: include_origin.take(),
                    levels: frame,
                }) {
                    yield Ok::<_, Infallible>(Event::default().data(data));
                }
            }
            let _ = rx.borrow_and_update();
        }
        loop {
            tokio::select! {
                biased;
                _ = station.cancelled.cancelled() => break,
                changed = rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let current = *rx.borrow_and_update();
                    if last_emitted_ms.is_some_and(|prev| current.stream_ms < prev) {
                        continue;
                    }
                    last_emitted_ms = Some(current.stream_ms);
                    let late_origin = if !origin_sent {
                        let found = token.as_deref().and_then(|key| station.listener_origin(key));
                        if found.is_some() {
                            origin_sent = true;
                        }
                        found
                    } else {
                        None
                    };
                    if let Ok(data) = serde_json::to_string(&LevelsEvent {
                        origin_ms: late_origin,
                        levels: current,
                    }) {
                        yield Ok::<_, Infallible>(Event::default().data(data));
                    }
                }
            }
        }
    };
    Ok((
        [(header::CACHE_CONTROL, "no-store, no-transform")],
        Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))),
    ))
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = terminate.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::to_bytes,
        http::{Method, Request},
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    #[tokio::test]
    async fn retune_ends_previous_stream_and_replaces_station() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        let before = radio.tune(
            "Lo-Fi Rain".to_owned(),
            false,
            LyricLanguage::English,
            None,
            dj::Settings::default(),
        );
        let id = radio.station().unwrap().id;
        let old_stream = stream(
            State(radio.clone()),
            Path(id),
            Query(ClientQuery::default()),
        )
        .await
        .unwrap();

        let after = radio.tune(
            "Dark Ambient".to_owned(),
            true,
            LyricLanguage::Japanese,
            Some("neon rain".to_owned()),
            dj::Settings::default(),
        );
        let old_bytes = to_bytes(old_stream.into_body(), 1024).await.unwrap();

        assert!(old_bytes.is_empty());
        assert_eq!(
            stream(State(radio), Path(id), Query(ClientQuery::default()))
                .await
                .unwrap_err(),
            StatusCode::NOT_FOUND
        );
        let before = serde_json::to_value(before).unwrap();
        let after = serde_json::to_value(after).unwrap();
        assert_eq!(before["station"]["genre"], "Lo-Fi Rain");
        assert_eq!(before["station"]["vocals"], false);
        assert_eq!(before["station"]["lyric_language"], "english");
        assert_eq!(after["station"]["genre"], "Dark Ambient");
        assert_eq!(after["station"]["vocals"], true);
        assert_eq!(after["station"]["lyric_language"], "japanese");
        assert_eq!(after["station"]["lyric_theme"], "neon rain");
        assert_eq!(after["station"]["segments_generated"], 0);
    }

    #[tokio::test]
    async fn invalid_genre_leaves_station_unchanged() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        for genre in ["   ".to_owned(), "a".repeat(161), "rain\nbeats".to_owned()] {
            let result = tune(
                State(radio.clone()),
                Json(TuneRequest {
                    genre,
                    vocals: false,
                    lyric_theme: None,
                    lyric_language: RawLyricLanguage::Omitted,
                    radio_dj: false,
                    dj_frequency: dj::Frequency::default(),
                }),
            )
            .await;
            assert!(matches!(result, Err((StatusCode::BAD_REQUEST, _))));
        }
        assert!(radio.station().is_none());
    }

    #[tokio::test]
    async fn tune_request_defaults_to_instrumental_and_validates_theme() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        let req: TuneRequest = serde_json::from_str(r#"{"genre":"Cyberpunk Noir"}"#).unwrap();
        assert!(!req.vocals);
        assert!(!req.radio_dj);
        assert!(req.lyric_theme.is_none());
        assert!(matches!(req.lyric_language, RawLyricLanguage::Omitted));

        let (code, Json(status)) = tune(State(radio.clone()), Json(req)).await.unwrap();
        assert_eq!(code, StatusCode::ACCEPTED);
        let status = serde_json::to_value(status).unwrap();
        assert_eq!(status["station"]["vocals"], false);
        assert_eq!(status["station"]["radio_dj"], false);
        assert_eq!(status["station"]["dj_frequency"], 3);
        assert_eq!(status["station"]["lyric_language"], "english");

        for theme in ["a".repeat(161), "neon\nrain".to_owned()] {
            let result = tune(
                State(radio.clone()),
                Json(TuneRequest {
                    genre: "Blade Runner Synthwave".to_owned(),
                    vocals: true,
                    lyric_theme: Some(theme),
                    lyric_language: RawLyricLanguage::Omitted,
                    radio_dj: false,
                    dj_frequency: dj::Frequency::default(),
                }),
            )
            .await;
            assert!(matches!(result, Err((StatusCode::BAD_REQUEST, _))));
        }
    }

    async fn station_request(app: &Router, method: Method, path: &str, body: Value) -> Response {
        app.clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .extension(ConnectInfo(SocketAddr::from((Ipv4Addr::LOCALHOST, 1234))))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    async fn station_json(response: Response, code: StatusCode) -> Value {
        assert_eq!(response.status(), code);
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        serde_json::from_slice::<Value>(&bytes).unwrap()["station"].clone()
    }

    #[tokio::test]
    async fn dj_frequency_updates_the_shared_station_and_survives_legacy_toggles() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        let app = router(radio.clone(), auth::Auth::new(None));
        let initial = station_request(
            &app,
            Method::POST,
            "/api/station",
            json!({"genre": "Synthwave", "radio_dj": true}),
        )
        .await;
        let initial = station_json(initial, StatusCode::ACCEPTED).await;
        assert_eq!(initial["radio_dj"], true);
        assert_eq!(initial["dj_frequency"], 3);

        let station = radio.station().unwrap();
        let path = format!("/api/station/{}/dj", station.id);
        for (payload, enabled, frequency) in [
            (json!({"frequency": 5}), true, 5),
            (json!({"enabled": false}), false, 5),
            (json!({"enabled": true}), true, 5),
            (json!({"enabled": true, "frequency": 1}), true, 1),
        ] {
            let updated = station_request(&app, Method::PUT, &path, payload).await;
            let updated = station_json(updated, StatusCode::OK).await;
            assert_eq!(updated["id"], station.id);
            assert_eq!(updated["radio_dj"], enabled);
            assert_eq!(updated["dj_frequency"], frequency);
            let shared = station_request(&app, Method::GET, "/api/status", Value::Null).await;
            assert_eq!(station_json(shared, StatusCode::OK).await, updated);
        }
        assert!(Arc::ptr_eq(&station, &radio.station().unwrap()));
        assert!(!station.cancelled.is_cancelled());

        drop(radio.listen(station.id).unwrap());
        let resumed = station_request(&app, Method::GET, "/api/status", Value::Null).await;
        let resumed = station_json(resumed, StatusCode::OK).await;
        assert_eq!(resumed["id"], station.id);
        assert_eq!(resumed["radio_dj"], true);
        assert_eq!(resumed["dj_frequency"], 1);

        let missing_path = format!("/api/station/{}/dj", station.id + 1);
        let missing =
            station_request(&app, Method::PUT, &missing_path, json!({"frequency": 3})).await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn dj_frequency_rejects_invalid_values_without_mutating_the_station() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        let app = router(radio.clone(), auth::Auth::new(None));
        let initial = station_request(
            &app,
            Method::POST,
            "/api/station",
            json!({"genre": "Synthwave", "dj_frequency": 5}),
        )
        .await;
        let initial = station_json(initial, StatusCode::ACCEPTED).await;
        assert_eq!(initial["radio_dj"], false);
        assert_eq!(initial["dj_frequency"], 5);
        let path = format!("/api/station/{}/dj", initial["id"]);

        for invalid in [
            json!(0),
            json!(6),
            json!(-1),
            json!(2.5),
            json!("3"),
            json!(true),
            Value::Null,
        ] {
            let tune = station_request(
                &app,
                Method::POST,
                "/api/station",
                json!({"genre": "Retune", "dj_frequency": invalid}),
            )
            .await;
            assert_eq!(tune.status(), StatusCode::UNPROCESSABLE_ENTITY, "{invalid}");
            let update = station_request(
                &app,
                Method::PUT,
                &path,
                json!({"enabled": true, "frequency": invalid}),
            )
            .await;
            assert_eq!(
                update.status(),
                StatusCode::UNPROCESSABLE_ENTITY,
                "{invalid}"
            );
        }
        let empty = station_request(&app, Method::PUT, &path, json!({})).await;
        assert_eq!(empty.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            serde_json::to_value(radio.status()).unwrap()["station"],
            initial
        );
    }

    #[tokio::test]
    async fn tune_request_supports_lyric_languages_and_rejects_invalid() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));

        for (payload, expected) in [
            (
                r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_theme":"neon rain"}"#,
                "english",
            ),
            (
                r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"english"}"#,
                "english",
            ),
            (
                r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"chinese"}"#,
                "chinese",
            ),
            (
                r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"japanese"}"#,
                "japanese",
            ),
            (
                r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"  Chinese "}"#,
                "chinese",
            ),
        ] {
            let req: TuneRequest = serde_json::from_str(payload).unwrap();
            let (code, Json(status)) = tune(State(radio.clone()), Json(req)).await.unwrap();
            assert_eq!(code, StatusCode::ACCEPTED);
            let status = serde_json::to_value(status).unwrap();
            assert_eq!(status["station"]["lyric_language"], expected);
        }

        for invalid_payload in [
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":""}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"   "}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"french"}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":"zh"}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":null}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":123}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":["chinese"]}"#,
            r#"{"genre":"Blade Runner Synthwave","vocals":true,"lyric_language":true}"#,
        ] {
            let req: TuneRequest = serde_json::from_str(invalid_payload).unwrap();
            let result = tune(State(radio.clone()), Json(req)).await;
            assert!(
                matches!(result, Err((StatusCode::BAD_REQUEST, _))),
                "expected 400 for payload: {invalid_payload}"
            );
        }
    }

    #[tokio::test]
    async fn levels_returns_not_found_for_failed_and_retuned_stations() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        radio.tune(
            "Lo-Fi Rain".to_owned(),
            false,
            LyricLanguage::English,
            None,
            dj::Settings::default(),
        );
        let station = radio.station().unwrap();
        let id = station.id;

        // Failed / cancelled station returns 404.
        station.set_phase(crate::radio::Phase::Failed);
        station.cancelled.cancel();
        let err = match levels(
            State(radio.clone()),
            Path(id),
            Query(ClientQuery::default()),
        )
        .await
        {
            Ok(_) => panic!("expected 404 for failed station"),
            Err(status) => status,
        };
        assert_eq!(err, StatusCode::NOT_FOUND);

        // Retuning replaces station ID; old ID returns 404.
        radio.tune(
            "Dark Ambient".to_owned(),
            false,
            LyricLanguage::English,
            None,
            dj::Settings::default(),
        );
        let err = match levels(State(radio), Path(id), Query(ClientQuery::default())).await {
            Ok(_) => panic!("expected 404 for retuned station"),
            Err(status) => status,
        };
        assert_eq!(err, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn levels_sse_emits_origin_ms_when_connected_before_stream() {
        let radio = Arc::new(Radio::new(CancellationToken::new()));
        radio.tune(
            "Blade Runner Synthwave".to_owned(),
            false,
            LyricLanguage::English,
            None,
            dj::Settings::default(),
        );
        let station = radio.station().unwrap();
        let id = station.id;

        // Client opens SSE before /api/stream registers origin_ms.
        let sse_response = levels(
            State(radio.clone()),
            Path(id),
            Query(ClientQuery {
                c: Some("tok-early".to_owned()),
            }),
        )
        .await
        .unwrap()
        .into_response();
        let reader = tokio::spawn(to_bytes(sse_response.into_body(), 16 * 1024));
        tokio::task::yield_now().await;

        // Advance stream_ms, then attach /api/stream with the same token.
        station.send_levels(audio::AudioLevels {
            stream_ms: 1500,
            low: 0.4,
            mid: 0.3,
            high: 0.2,
        });
        tokio::task::yield_now().await;
        let _audio_stream = stream(
            State(radio.clone()),
            Path(id),
            Query(ClientQuery {
                c: Some("tok-early".to_owned()),
            }),
        )
        .await
        .unwrap();

        // Next live frame should carry origin_ms = 1500.
        station.send_levels(audio::AudioLevels {
            stream_ms: 1550,
            low: 0.5,
            mid: 0.4,
            high: 0.3,
        });
        tokio::task::yield_now().await;
        station.cancelled.cancel();

        let body = reader.await.unwrap().unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(
            text.contains(r#""origin_ms":1500"#),
            "expected SSE to emit origin_ms=1500 on live frame after stream attached, got:\n{text}"
        );
    }
}

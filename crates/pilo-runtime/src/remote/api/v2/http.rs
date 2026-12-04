use std::{collections::HashMap, io::Write};

use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Path, Query},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use flate2::{Compression, write::GzEncoder};
use serde_json::{Map, Value, json};

use crate::{
    events::LIVE_IMAGE_PREFIX,
    host_api::{self, BinaryOutput, ErrorCode, HostApiError},
};

use super::super::{HostRequest, encoding_qualities};

const API_GZIP_MIN_BYTES: usize = 1024;
const API_GZIP_BLOCKING_THRESHOLD_BYTES: usize = 16 * 1024;

fn accepts_gzip(headers: &HeaderMap) -> bool {
    let [_, gzip, identity, wildcard] = encoding_qualities(headers);
    let gzip_q = gzip.or(wildcard).unwrap_or(0.0);
    gzip_q > 0.0 && gzip_q >= identity.unwrap_or(0.0)
}

fn gzip_bytes(input: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(input.len() / 3), Compression::fast());
    encoder.write_all(input).ok()?;
    let compressed = encoder.finish().ok()?;
    (compressed.len() < input.len()).then_some(compressed)
}

async fn maybe_gzip_envelope(
    envelope: Vec<u8>,
    headers: &HeaderMap,
) -> Result<(Vec<u8>, bool), HostApiError> {
    if envelope.len() < API_GZIP_MIN_BYTES || !accepts_gzip(headers) {
        return Ok((envelope, false));
    }
    if envelope.len() >= API_GZIP_BLOCKING_THRESHOLD_BYTES {
        let original = envelope;
        let (original, compressed) = tokio::task::spawn_blocking(move || {
            let compressed = gzip_bytes(&original);
            (original, compressed)
        })
        .await
        .map_err(|error| HostApiError::internal(format!("response compression failed: {error}")))?;
        Ok(match compressed {
            Some(bytes) => (bytes, true),
            None => (original, false),
        })
    } else if let Some(compressed) = gzip_bytes(&envelope) {
        Ok((compressed, true))
    } else {
        Ok((envelope, false))
    }
}

fn status_for_code(code: ErrorCode) -> StatusCode {
    match code {
        ErrorCode::Unauthorized => StatusCode::UNAUTHORIZED,
        ErrorCode::Forbidden => StatusCode::FORBIDDEN,
        ErrorCode::NotFound => StatusCode::NOT_FOUND,
        ErrorCode::InvalidParams => StatusCode::BAD_REQUEST,
        ErrorCode::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        ErrorCode::Timeout => StatusCode::REQUEST_TIMEOUT,
        ErrorCode::Internal => StatusCode::INTERNAL_SERVER_ERROR,
        ErrorCode::Conflict => StatusCode::CONFLICT,
        ErrorCode::OutcomeUnknown => StatusCode::BAD_GATEWAY,
    }
}

fn v2_error(error: HostApiError) -> Response {
    let status = if error.too_large {
        StatusCode::PAYLOAD_TOO_LARGE
    } else {
        status_for_code(error.code)
    };
    (status, Json(json!({ "ok": false, "error": error }))).into_response()
}

fn query_to_json(query: HashMap<String, String>) -> Result<Value, HostApiError> {
    let mut map = Map::with_capacity(query.len());
    for (key, value) in query {
        if key == "expectedFileSize" {
            let parsed = value
                .parse::<u64>()
                .map_err(|_| HostApiError::invalid("expectedFileSize must be an integer"))?;
            map.insert(key, Value::from(parsed));
        } else {
            map.insert(key, Value::String(value));
        }
    }
    Ok(Value::Object(map))
}

pub(in crate::remote::api) async fn call(
    host: HostRequest,
    headers: HeaderMap,
    Path(method): Path<String>,
    body: Bytes,
) -> Response {
    let params = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice::<Value>(&body) {
            Ok(value) => value,
            Err(error) => {
                return v2_error(HostApiError::invalid(format!("invalid JSON body: {error}")));
            }
        }
    };
    match host_api::call_json_bytes(&host.runtime, &host.principal, &method, params).await {
        Ok(result_bytes) => {
            let mut envelope = Vec::with_capacity(22 + result_bytes.len());
            envelope.extend_from_slice(br#"{"ok":true,"result":"#);
            envelope.extend_from_slice(&result_bytes);
            envelope.push(b'}');
            let (payload, compressed) = match maybe_gzip_envelope(envelope, &headers).await {
                Ok(result) => result,
                Err(error) => return v2_error(error),
            };
            let mut response = Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::VARY, "Accept-Encoding");
            if compressed {
                response = response.header(header::CONTENT_ENCODING, "gzip");
            }
            response
                .body(Body::from(payload))
                .unwrap_or_else(|error| v2_error(HostApiError::internal(error.to_string())))
        }
        Err(error) => v2_error(error),
    }
}

pub(in crate::remote::api) async fn upload(
    host: HostRequest,
    Path(method): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Body,
) -> Response {
    let Some(spec) = host_api::methods().iter().find(|spec| spec.name == method) else {
        return v2_error(HostApiError::not_found(format!(
            "Unknown Host API method '{method}'"
        )));
    };
    if !host.principal.allows(spec.scope) {
        return v2_error(HostApiError::new(
            ErrorCode::Forbidden,
            format!("Access to '{method}' is forbidden"),
        ));
    }
    let Some(limit) = spec.limits.max_binary_input_bytes else {
        return v2_error(HostApiError::invalid(format!(
            "Invalid request kind for '{method}'"
        )));
    };
    let data = match axum::body::to_bytes(body, limit).await {
        Ok(bytes) => bytes,
        Err(_) => {
            let message = if method == "chat.files.upload" {
                "chat attachment exceeds the 10 MB limit".to_owned()
            } else {
                format!("'{method}' binary input exceeds {limit} bytes")
            };
            return v2_error(HostApiError::too_large(message));
        }
    };
    let params = match query_to_json(query) {
        Ok(params) => params,
        Err(error) => return v2_error(error),
    };
    match host.binary(&method, params, Some(&data)).await {
        Ok(BinaryOutput::Json(value)) => {
            Json(json!({ "ok": true, "result": value })).into_response()
        }
        Ok(BinaryOutput::Bytes(_)) => {
            v2_error(HostApiError::internal("expected JSON result from upload"))
        }
        Err(error) => v2_error(error),
    }
}

pub(in crate::remote::api) async fn blob(
    host: HostRequest,
    Path(method): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let cache_control = if method == "session.historyImage"
        && query
            .get("imageId")
            .is_some_and(|id| !id.starts_with(LIVE_IMAGE_PREFIX))
    {
        "private, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    let params = match query_to_json(query) {
        Ok(params) => params,
        Err(error) => return v2_error(error),
    };
    match host.binary(&method, params, None).await {
        Ok(BinaryOutput::Bytes(bytes)) if bytes.len() > host_api::MAX_BLOB_OUTPUT_BYTES => {
            v2_error(HostApiError::too_large(format!(
                "'{method}' binary output exceeds {} bytes",
                host_api::MAX_BLOB_OUTPUT_BYTES
            )))
        }
        Ok(BinaryOutput::Bytes(bytes)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::CACHE_CONTROL, cache_control)
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .body(Body::from(bytes))
            .unwrap_or_else(|error| v2_error(HostApiError::internal(error.to_string()))),
        Ok(BinaryOutput::Json(_)) => {
            v2_error(HostApiError::internal("expected binary output from blob"))
        }
        Err(error) => v2_error(error),
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use flate2::read::GzDecoder;

    use super::*;

    fn gunzip(bytes: &[u8]) -> Vec<u8> {
        let mut decoder = GzDecoder::new(bytes);
        let mut out = Vec::new();
        decoder.read_to_end(&mut out).unwrap();
        out
    }

    #[tokio::test]
    async fn gzips_large_json_envelopes_when_accepted_and_skips_small_or_rejected() {
        let small = br#"{"ok":true,"result":{"ok":true}}"#.to_vec();
        let mut gzip_headers = HeaderMap::new();
        gzip_headers.insert(header::ACCEPT_ENCODING, "br, gzip".parse().unwrap());

        let (payload, compressed) = maybe_gzip_envelope(small.clone(), &gzip_headers)
            .await
            .unwrap();
        assert!(!compressed);
        assert_eq!(payload, small);

        // Inline threshold (>= 1 KiB, < 16 KiB)
        let medium =
            format!(r#"{{"ok":true,"result":"{}"}}"#, "hello pilo ".repeat(200)).into_bytes();
        let (payload, compressed) = maybe_gzip_envelope(medium.clone(), &gzip_headers)
            .await
            .unwrap();
        assert!(compressed);
        assert!(payload.len() < medium.len());
        assert_eq!(gunzip(&payload), medium);

        // Blocking-pool threshold (>= 16 KiB)
        let large = format!(
            r#"{{"ok":true,"result":"{}"}}"#,
            "transcript message payload ".repeat(1500)
        )
        .into_bytes();
        assert!(large.len() >= API_GZIP_BLOCKING_THRESHOLD_BYTES);
        let (payload, compressed) = maybe_gzip_envelope(large.clone(), &gzip_headers)
            .await
            .unwrap();
        assert!(compressed);
        assert!(payload.len() < large.len() / 5);
        assert_eq!(gunzip(&payload), large);

        // Respects Accept-Encoding rejection or missing header
        for header_value in [None, Some("gzip;q=0"), Some("identity;q=1, gzip;q=0.5")] {
            let mut headers = HeaderMap::new();
            if let Some(value) = header_value {
                headers.insert(header::ACCEPT_ENCODING, value.parse().unwrap());
            }
            let (payload, compressed) =
                maybe_gzip_envelope(medium.clone(), &headers).await.unwrap();
            assert!(!compressed, "header={header_value:?}");
            assert_eq!(payload, medium);
        }
    }
}

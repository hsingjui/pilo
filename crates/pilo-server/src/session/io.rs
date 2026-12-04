use std::{path::PathBuf, process::Command, time::UNIX_EPOCH};

use pilo_protocol::MAX_BINARY_PAYLOAD_BYTES;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::agent_dir;
use crate::to_value;

#[derive(Deserialize)]
pub(crate) struct SessionReadParams {
    path: String,
    #[serde(default)]
    offset: u64,
    #[serde(default = "default_session_read_limit")]
    limit: usize,
    #[serde(rename = "hashPrefixBytes")]
    hash_prefix_bytes: Option<u64>,
    encoding: Option<SessionReadEncoding>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SessionReadEncoding {
    Zstd,
}

#[derive(Deserialize)]
pub(crate) struct SessionDeleteParams {
    path: String,
}

const fn default_session_read_limit() -> usize {
    8 * 1024 * 1024
}

fn checked_session_file(path: &str) -> Result<PathBuf, String> {
    let requested = PathBuf::from(path);
    if requested.extension().and_then(|value| value.to_str()) != Some("jsonl") {
        return Err("session path must point to a JSONL file".to_owned());
    }
    let sessions_root = agent_dir()
        .map(|root| root.join("sessions"))
        .ok_or_else(|| "Pi agent directory is unavailable".to_owned())?
        .canonicalize()
        .map_err(|error| format!("Pi session directory is not accessible: {error}"))?;
    let canonical = requested
        .canonicalize()
        .map_err(|error| format!("session file '{path}' is not accessible: {error}"))?;
    if !canonical.starts_with(&sessions_root) {
        return Err("session path must stay inside the Pi session directory".to_owned());
    }
    Ok(canonical)
}

pub(crate) fn session_read(params: SessionReadParams) -> Result<(Value, Vec<u8>), String> {
    let path = checked_session_file(&params.path)?;
    let mut file = std::fs::File::open(&path)
        .map_err(|error| format!("failed to open session '{}': {error}", path.display()))?;
    let fingerprint = |metadata: std::fs::Metadata| {
        let mtime_ns = metadata
            .modified()
            .ok()
            .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
            .map(|value| value.as_nanos() as u64)
            .unwrap_or(0);
        (metadata.len(), mtime_ns)
    };
    let (file_size, file_mtime_ns) =
        fingerprint(file.metadata().map_err(|error| error.to_string())?);
    use std::io::{Read as _, Seek as _, SeekFrom};
    let prefix_sha256 = if let Some(prefix_bytes) = params.hash_prefix_bytes {
        let len = prefix_bytes.min(file_size);
        let mut hasher = Sha256::new();
        let read = std::io::copy(&mut (&mut file).take(len), &mut hasher)
            .map_err(|error| error.to_string())?;
        if read != len {
            return Err("session changed while hashing its prefix".to_owned());
        }
        Some(format!("{:x}", hasher.finalize()))
    } else {
        None
    };
    file.seek(SeekFrom::Start(params.offset))
        .map_err(|error| error.to_string())?;
    let limit = params.limit.min(MAX_BINARY_PAYLOAD_BYTES);
    let snapshot_remaining = file_size.saturating_sub(params.offset);
    let read_limit = (limit as u64).min(snapshot_remaining);
    let mut data = Vec::with_capacity((read_limit as usize).min(1024 * 1024));
    file.take(read_limit)
        .read_to_end(&mut data)
        .map_err(|error| error.to_string())?;
    let next_offset = params.offset.saturating_add(data.len() as u64);
    let mut metadata = json!({
        "nextOffset": next_offset,
        "eof": next_offset >= file_size,
        "fileSize": file_size,
        "fileMtimeNs": file_mtime_ns,
    });
    if let Some(digest) = prefix_sha256 {
        let current = std::fs::metadata(&path).map_err(|error| error.to_string())?;
        if fingerprint(current) != (file_size, file_mtime_ns) {
            return Err("session changed while hashing its prefix".to_owned());
        }
        metadata["prefixSha256"] = json!(digest);
    }
    if let Some(SessionReadEncoding::Zstd) = params.encoding {
        metadata["encoding"] = json!("zstd");
        metadata["rawLength"] = json!(data.len());
        data = compress_session_chunk(&data)
            .map_err(|error| format!("failed to compress session chunk: {error}"))?;
    }
    Ok((metadata, data))
}

fn compress_session_chunk(data: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut compressor = zstd::bulk::Compressor::new(3)?;
    compressor.include_checksum(true)?;
    compressor.compress(data)
}

/// Delete a Pi session using the same policy as Pi's interactive session selector:
/// prefer the optional `trash` CLI (or `gio trash` on Linux), then fall back to
/// permanent file removal.
pub(crate) fn session_delete(
    params: SessionDeleteParams,
    trash_only: bool,
) -> Result<Value, String> {
    let path = checked_session_file(&params.path)?;
    let mut trash = Command::new("trash");
    if params.path.starts_with('-') {
        trash.arg("--");
    }
    let trashed = trash.arg(&path).status().is_ok_and(|status| status.success())
        // Stock Linux desktops ship GLib's `gio trash` rather than a `trash` command.
        || (cfg!(target_os = "linux")
            && Command::new("gio")
                .arg("trash")
                .arg("--")
                .arg(&path)
                .status()
                .is_ok_and(|status| status.success()));
    if trashed || (!trash_only && !path.exists()) {
        return Ok(json!({ "method": "trash" }));
    }
    if trash_only {
        return Err(
            "cannot move session to trash; permanent deletion was not attempted".to_owned(),
        );
    }

    std::fs::remove_file(&path)
        .map_err(|error| format!("failed to delete session '{}': {error}", path.display()))?;
    Ok(json!({ "method": "unlink" }))
}

pub(crate) fn session_discover() -> Result<Value, String> {
    let Some(root) = agent_dir().map(|root| root.join("sessions")) else {
        return to_value(Vec::<Value>::new());
    };
    let mut headers = Vec::new();
    let Ok(projects) = std::fs::read_dir(root) else {
        return to_value(headers);
    };
    'outer: for project in projects.flatten() {
        let Ok(files) = std::fs::read_dir(project.path()) else {
            continue;
        };
        for entry in files.flatten() {
            if headers.len() >= 500 {
                break 'outer;
            }
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(file) = std::fs::File::open(path) else {
                continue;
            };
            let mut reader = std::io::BufReader::new(file);
            let mut line = String::new();
            use std::io::BufRead as _;
            if reader.read_line(&mut line).is_ok()
                && let Ok(value) = serde_json::from_str::<Value>(line.trim())
            {
                headers.push(value);
            }
        }
    }
    to_value(headers)
}

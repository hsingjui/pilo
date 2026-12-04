use std::io;

use prost::Message;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub mod markers;
mod pi_extensions;
pub use pi_extensions::{BuiltinExtension, SshWorkspaceConfig};

mod wire {
    include!(concat!(env!("OUT_DIR"), "/pilo.protocol.rs"));
}

pub const PROTOCOL_VERSION: u32 = 3;
pub const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_BINARY_PAYLOAD_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_CHAT_FILE_BYTES: usize = 10 * 1024 * 1024;
/// Methods the Host requires during the handshake; adding one rejects older servers.
pub const REQUIRED_SERVER_CAPABILITIES: &[&str] = &[
    "server.ping",
    "server.status",
    "environment.inspect",
    "command.run",
    "fs.read_dir",
    "fs.read_file",
    "file_link.read",
    "fs.write_file",
    "fs.stat",
    "fs.mkdir",
    "fs.mkdir_absolute",
    "fs.rename",
    "fs.remove",
    "fs.search",
    "chat.file_upload",
    "chat.file_remove",
    "session.scan",
    "session.activity",
    "session.search",
    "session.read",
    "session.delete",
    "session.discover",
    "session.watch_start",
    "session.watch_stop",
    "preview.ports",
    "terminal.open",
    "terminal.write",
    "terminal.resize",
    "terminal.close",
    "pi.start",
    "pi.send",
    "pi.interrupt",
    "pi.stop",
];
pub const SESSION_READ_ZSTD_CAPABILITY: &str = "session.read.zstd";

/// Capabilities beyond the handshake baseline; Hosts can work without them.
pub const OPTIONAL_SERVER_CAPABILITIES: &[&str] = &[
    "pi.attach",
    "pi.check_idle",
    "workspace.ensure_default",
    "environment.pi_probe",
    "session.trash",
    SESSION_READ_ZSTD_CAPABILITY,
];

/// Every capability a server advertises in `server.ping`.
pub fn server_capabilities() -> impl Iterator<Item = &'static str> {
    REQUIRED_SERVER_CAPABILITIES
        .iter()
        .chain(OPTIONAL_SERVER_CAPABILITIES)
        .copied()
}

#[derive(Clone, Debug, PartialEq)]
pub enum Envelope {
    Request {
        id: u64,
        method: String,
        params: Value,
        binary: Vec<Vec<u8>>,
    },
    Response {
        id: u64,
        result: Option<Value>,
        binary: Vec<Vec<u8>>,
        error: Option<RpcError>,
    },
    Event {
        stream_id: String,
        event: String,
        data: Value,
        binary: Vec<Vec<u8>>,
    },
}

#[derive(Deserialize, Serialize)]
pub struct FileLinkMetadata {
    pub path: String,
}

impl Envelope {
    pub fn request(id: u64, method: impl Into<String>, params: Value) -> Self {
        Self::Request {
            id,
            method: method.into(),
            params,
            binary: Vec::new(),
        }
    }

    pub fn request_with_binary(
        id: u64,
        method: impl Into<String>,
        params: Value,
        binary: Vec<Vec<u8>>,
    ) -> Self {
        Self::Request {
            id,
            method: method.into(),
            params,
            binary,
        }
    }

    pub fn response(id: u64, result: Value) -> Self {
        Self::Response {
            id,
            result: Some(result),
            binary: Vec::new(),
            error: None,
        }
    }

    pub fn response_with_binary(id: u64, result: Value, binary: Vec<Vec<u8>>) -> Self {
        Self::Response {
            id,
            result: Some(result),
            binary,
            error: None,
        }
    }

    pub fn error(id: u64, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Response {
            id,
            result: None,
            binary: Vec::new(),
            error: Some(RpcError {
                code: code.into(),
                message: message.into(),
            }),
        }
    }

    pub fn event(stream_id: impl Into<String>, event: impl Into<String>, data: Value) -> Self {
        Self::Event {
            stream_id: stream_id.into(),
            event: event.into(),
            data,
            binary: Vec::new(),
        }
    }

    pub fn event_with_binary(
        stream_id: impl Into<String>,
        event: impl Into<String>,
        data: Value,
        binary: Vec<Vec<u8>>,
    ) -> Self {
        Self::Event {
            stream_id: stream_id.into(),
            event: event.into(),
            data,
            binary,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RpcError {
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerPing {
    pub protocol_version: u32,
    pub server_version: String,
    pub os: String,
    pub arch: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub protocol_version: u32,
    pub server_version: String,
    pub pid: u32,
    pub uptime_ms: u64,
    pub active_requests: usize,
    pub max_in_flight_requests: usize,
    pub pi_processes: usize,
    pub terminals: usize,
    pub session_watchers: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInfo {
    pub cwd: String,
    pub path: String,
    pub home: String,
    pub shell: String,
    pub pi_executable: String,
    pub pi_version: String,
    pub node_executable: String,
    pub node_version: String,
    pub git_executable: String,
    pub git_version: String,
    pub git_branch: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiExecutableInfo {
    pub executable: String,
    pub version: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FsEntryKind {
    File,
    Directory,
    Symlink,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub path: String,
    pub name: String,
    pub kind: FsEntryKind,
    pub size: u64,
    pub modified_at_ms: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFile {
    pub path: String,
    pub size: u64,
    pub mtime_ns: u64,
    pub header: Value,
    #[serde(default)]
    pub unchanged: bool,
    #[serde(default)]
    pub deferred: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_user_message_preview: Option<String>,
    /// The whole file was searched for a session name at this size and mtime.
    /// Without a `name`, the Host may store it as confirmed untitled and stop
    /// asking pilo-server to recover the name until the file changes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub name_scanned: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutput {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

fn encode_json(value: &Value) -> io::Result<Vec<u8>> {
    serde_json::to_vec(value).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

fn decode_json(bytes: &[u8]) -> io::Result<Value> {
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(bytes).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

fn into_wire(envelope: Envelope) -> io::Result<wire::Envelope> {
    use wire::envelope::Payload;
    let payload = match envelope {
        Envelope::Request {
            id,
            method,
            params,
            binary,
        } => Payload::Request(wire::Request {
            id,
            method,
            json: if params.is_null() {
                Vec::new()
            } else {
                encode_json(&params)?
            },
            binary,
        }),
        Envelope::Response {
            id,
            result,
            binary,
            error,
        } => Payload::Response(wire::Response {
            id,
            json: result
                .as_ref()
                .map(encode_json)
                .transpose()?
                .unwrap_or_default(),
            binary,
            error: error.map(|error| wire::RpcError {
                code: error.code,
                message: error.message,
            }),
        }),
        Envelope::Event {
            stream_id,
            event,
            data,
            binary,
        } => Payload::Event(wire::Event {
            stream_id,
            event,
            json: if data.is_null() {
                Vec::new()
            } else {
                encode_json(&data)?
            },
            binary,
        }),
    };
    Ok(wire::Envelope {
        payload: Some(payload),
    })
}

fn from_wire(envelope: wire::Envelope) -> io::Result<Envelope> {
    use wire::envelope::Payload;
    match envelope.payload.ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "pilo protobuf envelope has no payload",
        )
    })? {
        Payload::Request(request) => Ok(Envelope::Request {
            id: request.id,
            method: request.method,
            params: decode_json(&request.json)?,
            binary: request.binary,
        }),
        Payload::Response(response) => Ok(Envelope::Response {
            id: response.id,
            result: if response.json.is_empty() {
                None
            } else {
                Some(decode_json(&response.json)?)
            },
            binary: response.binary,
            error: response.error.map(|error| RpcError {
                code: error.code,
                message: error.message,
            }),
        }),
        Payload::Event(event) => Ok(Envelope::Event {
            stream_id: event.stream_id,
            event: event.event,
            data: decode_json(&event.json)?,
            binary: event.binary,
        }),
    }
}

pub async fn read_frame<R>(reader: &mut R) -> io::Result<Option<Envelope>>
where
    R: AsyncRead + Unpin,
{
    let mut length = [0_u8; 4];
    match reader.read_exact(&mut length).await {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }
    let length = u32::from_le_bytes(length) as usize;
    if length == 0 || length > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid pilo protocol frame length {length}"),
        ));
    }
    let mut payload = vec![0_u8; length];
    reader.read_exact(&mut payload).await?;
    let wire = wire::Envelope::decode(payload.as_slice())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    from_wire(wire).map(Some)
}

pub fn encode_frame(envelope: Envelope) -> io::Result<Vec<u8>> {
    let wire = into_wire(envelope)?;
    let length = wire.encoded_len();
    if length == 0 || length > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid pilo protocol payload length {length}"),
        ));
    }
    let mut frame = Vec::with_capacity(4 + length);
    frame.extend_from_slice(&(length as u32).to_le_bytes());
    wire.encode(&mut frame)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    Ok(frame)
}

pub async fn write_frame<W>(writer: &mut W, envelope: Envelope) -> io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    let frame = encode_frame(envelope)?;
    writer.write_all(&frame).await?;
    writer.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_link_metadata_preserves_the_wire_shape() {
        let json = serde_json::json!({ "path": "/workspace/报告.md" });
        let metadata: FileLinkMetadata = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(metadata.path, "/workspace/报告.md");
        assert_eq!(serde_json::to_value(metadata).unwrap(), json);
    }

    #[tokio::test]
    async fn frame_round_trip_preserves_envelope_and_binary() {
        let expected = Envelope::request_with_binary(
            7,
            "fs.write_file",
            serde_json::json!({ "path": "asset.bin" }),
            vec![vec![0, 1, 2, 254, 255]],
        );
        let (mut client, mut server) = tokio::io::duplex(4096);
        let write = tokio::spawn(async move { write_frame(&mut client, expected).await.unwrap() });
        let decoded = read_frame(&mut server).await.unwrap().unwrap();
        write.await.unwrap();
        assert_eq!(
            decoded,
            Envelope::request_with_binary(
                7,
                "fs.write_file",
                serde_json::json!({ "path": "asset.bin" }),
                vec![vec![0, 1, 2, 254, 255]],
            )
        );
    }

    #[test]
    fn wire_binary_is_not_json_or_base64() {
        let bytes = vec![0, 1, 2, 254, 255];
        let wire = into_wire(Envelope::event_with_binary(
            "terminal:1",
            "terminal.output",
            Value::Null,
            vec![bytes.clone()],
        ))
        .unwrap();
        let mut encoded = Vec::new();
        wire.encode(&mut encoded).unwrap();
        assert!(encoded.windows(bytes.len()).any(|window| window == bytes));
        assert!(!encoded.windows(8).any(|window| window == b"AAEC/v8="));
    }
}

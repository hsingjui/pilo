use std::{
    path::PathBuf,
    process::Stdio,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use pilo_protocol::{
    Envelope, PROTOCOL_VERSION, SESSION_READ_ZSTD_CAPABILITY, encode_frame, read_frame, write_frame,
};
use serde_json::{Value, json};
use tokio::process::Command;

#[tokio::test]
async fn stdio_server_speaks_protobuf_and_preserves_binary_bytes() {
    let executable = env!("CARGO_BIN_EXE_pilo-server");
    let mut child = Command::new(executable)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .expect("failed to spawn pilo-server");
    let mut stdin = child.stdin.take().expect("missing server stdin");
    let mut stdout = child.stdout.take().expect("missing server stdout");

    write_frame(&mut stdin, Envelope::request(1, "server.ping", Value::Null))
        .await
        .unwrap();
    let ping = read_frame(&mut stdout).await.unwrap().unwrap();
    let Envelope::Response {
        id,
        result: Some(result),
        binary,
        error: None,
    } = ping
    else {
        panic!("unexpected ping response: {ping:?}");
    };
    assert_eq!(id, 1);
    assert!(binary.is_empty());
    assert_eq!(
        result.get("protocolVersion").and_then(Value::as_u64),
        Some(PROTOCOL_VERSION as u64)
    );
    assert!(
        result["capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!(SESSION_READ_ZSTD_CAPABILITY))
    );

    let (program, args) = if cfg!(windows) {
        (
            "powershell.exe",
            vec![
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                // Avoid PowerShell's text pipeline so every byte is preserved.
                "[Console]::OpenStandardInput().CopyTo([Console]::OpenStandardOutput())",
            ],
        )
    } else {
        ("/bin/cat", vec![])
    };
    let input = vec![0, 1, 2, 3, 254, 255];
    write_frame(
        &mut stdin,
        Envelope::request_with_binary(
            2,
            "command.run",
            json!({
                "project": std::env::temp_dir(),
                "program": program,
                "args": args,
                "timeoutMs": 5_000,
            }),
            vec![input.clone()],
        ),
    )
    .await
    .unwrap();
    let response = read_frame(&mut stdout).await.unwrap().unwrap();
    let Envelope::Response {
        id,
        result: Some(result),
        binary,
        error: None,
    } = response
    else {
        panic!("unexpected command response: {response:?}");
    };
    assert_eq!(id, 2);
    assert_eq!(result.get("code").and_then(Value::as_i64), Some(0));
    assert_eq!(binary, vec![input, Vec::new()]);

    drop(stdin);
    let status = child.wait().await.unwrap();
    assert!(status.success());
}

#[cfg(unix)]
#[tokio::test]
async fn closing_server_stdin_reaps_running_pi_process() {
    use std::os::unix::fs::PermissionsExt;
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/shutdown-tests");
    std::fs::create_dir_all(&dir).unwrap();
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let fake_pi = dir.join(format!("pi-{unique}.sh"));
    std::fs::write(
        &fake_pi,
        "#!/bin/sh\nprintf '{\"type\":\"test_pid\",\"pid\":%s}\\n' \"$$\"\nexec cat\n",
    )
    .unwrap();
    std::fs::set_permissions(&fake_pi, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut server = Command::new(env!("CARGO_BIN_EXE_pilo-server"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = server.stdin.take().unwrap();
    let mut stdout = server.stdout.take().unwrap();
    write_frame(
        &mut stdin,
        Envelope::request(
            1,
            "pi.start",
            json!({
                "streamId": "shutdown-pi", "project": dir, "piExecutable": fake_pi,
            }),
        ),
    )
    .await
    .unwrap();
    let pid = tokio::time::timeout(std::time::Duration::from_secs(15), async {
        let mut started = false;
        let mut pid = None;
        while !started || pid.is_none() {
            match read_frame(&mut stdout).await.unwrap().unwrap() {
                Envelope::Response {
                    id: 1, error: None, ..
                } => started = true,
                Envelope::Response {
                    error: Some(error), ..
                } => panic!("pi.start failed: {error:?}"),
                Envelope::Event { event, binary, .. } if event == "pi.rpc_json" => {
                    let message: Value = serde_json::from_slice(&binary[0]).unwrap();
                    pid = message.get("pid").and_then(Value::as_u64);
                }
                _ => {}
            }
        }
        pid.unwrap()
    })
    .await
    .unwrap();
    drop(stdin);
    // Keep draining stdout while EOF cleanup finishes, just like ServerClient.
    let drain =
        tokio::spawn(async move { while read_frame(&mut stdout).await.unwrap().is_some() {} });
    let status = tokio::time::timeout(std::time::Duration::from_secs(3), server.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success());
    drain.await.unwrap();
    let alive = Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .unwrap();
    assert!(
        !alive.success(),
        "Pi child should be reaped after server EOF"
    );
    std::fs::remove_file(fake_pi).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn forwards_follow_up_as_prompt_at_settlement_but_rejects_it_after_stall() {
    use std::{os::unix::fs::PermissionsExt, time::Duration};

    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target")
        .join(format!("follow-up-{}-{unique}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let fake_pi = dir.join("pi.sh");
    // Finish the turn after the input arrives, but before handling it. Echo the
    // input to expose exactly what was written to Pi, including duplicates.
    std::fs::write(
        &fake_pi,
        r#"#!/bin/sh
printf '%s\n' '{"type":"agent_start"}'
IFS= read -r command || exit
printf '%s\n' '{"type":"agent_settled"}' "$command"
printf '%s\n' '{"type":"response","command":"prompt","id":"follow-up","success":true,"data":{"disposition":"started"}}'
while IFS= read -r command; do
    case "$command" in
        *'"test_stall"'*)
            printf '%s\n' '{"type":"agent_start"}' '{"type":"agent_end","messages":[{"role":"assistant","errorMessage":"PILO_STREAM_STALLED: test"}]}' '{"type":"agent_settled"}' ;;
        *) printf '%s\n' "$command" ;;
    esac
done
"#,
    )
    .unwrap();
    std::fs::set_permissions(&fake_pi, std::fs::Permissions::from_mode(0o700)).unwrap();

    let mut server = Command::new(env!("CARGO_BIN_EXE_pilo-server"))
        .env("PILO_SERVER_RUNTIME_DIR", &dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = server.stdin.take().unwrap();
    let mut stdout = server.stdout.take().unwrap();
    let send = |command| json!({ "streamId": "follow-up-test", "command": command });
    let forwarded = json!({
        "type": "prompt", "id": "follow-up", "message": "follow-up", "streamingBehavior": "followUp",
        "images": [{"type": "image", "mimeType": "image/png", "data": "AQID"}],
    });
    let mut follow_up = forwarded.clone();
    follow_up["type"] = json!("pilo_follow_up_prompt");
    follow_up["piloQueueOwner"] = json!("test-owner");
    let fresh = json!({ "type": "prompt", "id": "fresh", "message": "explicit send" });
    let history = json!({
        "type": "pilo_read_transcript_history", "id": "history", "arguments": {"id": "history"},
    });

    for (index, (method, params, expected_events, expected_error)) in [
        (
            "pi.start",
            json!({
                "streamId": "follow-up-test", "project": dir, "piExecutable": fake_pi,
                "noSession": true, "builtinExtensions": [{"id": "stream-guard"}],
            }),
            vec![json!({"type": "agent_start"})],
            None,
        ),
        (
            "pi.send",
            send(follow_up.clone()),
            vec![
                json!({"type": "agent_settled"}),
                forwarded,
                json!({"type": "response", "command": "prompt", "id": "follow-up", "success": true, "data": {"disposition": "started"}}),
            ],
            None,
        ),
        (
            "pi.send",
            send(json!({"type": "test_stall"})),
            vec![
                json!({"type": "agent_start"}),
                json!({"type": "agent_end", "messages": [{"role": "assistant", "errorMessage": "PILO_STREAM_STALLED: test"}]}),
                json!({"type": "agent_settled"}),
            ],
            None,
        ),
        (
            "pi.send",
            send(history),
            vec![json!({
                "type": "prompt", "id": "history", "message": "/pilo-transcript-history {\"id\":\"history\"}",
            })],
            None,
        ),
        (
            "pi.send",
            send(follow_up),
            vec![],
            Some("PILO_STALLED_TURN_INPUT_CLOSED"),
        ),
        ("pi.send", send(fresh.clone()), vec![fresh], None),
    ]
    .into_iter()
    .enumerate()
    {
        let id = index as u64 + 1;
        write_frame(&mut stdin, Envelope::request(id, method, params))
            .await
            .unwrap();
        let mut events = expected_events.into_iter().peekable();
        let mut answered = false;
        while !answered || events.peek().is_some() {
            let frame = tokio::time::timeout(Duration::from_secs(10), read_frame(&mut stdout))
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            match frame {
                Envelope::Response { id: reply_id, error, .. } if !answered => {
                    assert_eq!(reply_id, id);
                    assert_eq!(error.as_ref().map(|error| error.message.as_str()), expected_error);
                    answered = true;
                }
                Envelope::Event { stream_id, event, binary, .. }
                    if stream_id == "follow-up-test" && event == "pi.rpc_json" =>
                {
                    let actual: Value = serde_json::from_slice(&binary[0]).unwrap();
                    assert_eq!(Some(actual), events.next());
                }
                other => panic!("unexpected frame for request {id}: {other:?}"),
            }
        }
    }

    drop(stdin);
    let status = tokio::time::timeout(Duration::from_secs(5), server.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success());
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn session_read_returns_file_fingerprint() {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let base = std::env::temp_dir().join(format!(
        "pilo-server-session-read-test-{}-{unique}",
        std::process::id()
    ));
    let agent_dir: PathBuf = base.join("agent");
    let sessions_dir = agent_dir.join("sessions");
    std::fs::create_dir_all(&sessions_dir).unwrap();
    let session_path = sessions_dir.join("history.jsonl");
    let contents = b"{\"type\":\"session\",\"version\":3}\n";
    std::fs::write(&session_path, contents).unwrap();

    let executable = env!("CARGO_BIN_EXE_pilo-server");
    let mut child = Command::new(executable)
        .env("PI_CODING_AGENT_DIR", &agent_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .expect("failed to spawn pilo-server");
    let mut stdin = child.stdin.take().expect("missing server stdin");
    let mut stdout = child.stdout.take().expect("missing server stdout");

    write_frame(
        &mut stdin,
        Envelope::request(
            1,
            "session.read",
            json!({
                "path": session_path.to_string_lossy(),
                "offset": 0,
                "limit": 1,
            }),
        ),
    )
    .await
    .unwrap();
    let response = read_frame(&mut stdout).await.unwrap().unwrap();
    let Envelope::Response {
        id,
        result: Some(result),
        binary,
        error: None,
    } = response
    else {
        panic!("unexpected session.read response: {response:?}");
    };

    assert_eq!(id, 1);
    assert_eq!(
        result.get("fileSize").and_then(Value::as_u64),
        Some(contents.len() as u64)
    );
    assert!(
        result
            .get("fileMtimeNs")
            .and_then(Value::as_u64)
            .is_some_and(|value| value > 0)
    );
    assert_eq!(result.get("nextOffset").and_then(Value::as_u64), Some(1));
    assert_eq!(result.get("eof").and_then(Value::as_bool), Some(false));
    assert_eq!(binary, vec![contents[..1].to_vec()]);

    drop(stdin);
    let status = child.wait().await.unwrap();
    assert!(status.success());
    std::fs::remove_dir_all(base).unwrap();
}

#[tokio::test]
async fn session_read_zstd_preserves_raw_ranges() {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let agent_dir = std::env::temp_dir().join(format!(
        "pilo-server-zstd-test-{}-{unique}",
        std::process::id()
    ));
    let sessions = agent_dir.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let path = sessions.join("history.jsonl");
    let header = b"{\"type\":\"session\",\"version\":3,\"id\":\"transport-test\"}\n";
    let mut contents = header.to_vec();
    for i in 0..32_768 {
        let entry = json!({
            "type": "message", "id": format!("m{i}"),
            "parentId": (i > 0).then(|| format!("m{}", i - 1)),
            "timestamp": "2026-01-01T00:00:00.000Z",
            "message": {
                "role": "assistant",
                "content": [{
                    "type": "text",
                    "text": format!("Step {i}: {}", "The test passed. Here is what I checked. ".repeat(8)),
                }],
            },
        });
        serde_json::to_writer(&mut contents, &entry).unwrap();
        contents.push(b'\n');
    }
    std::fs::write(&path, &contents).unwrap();

    let mut child = Command::new(env!("CARGO_BIN_EXE_pilo-server"))
        .env("PI_CODING_AGENT_DIR", &agent_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let offset = header.len();
    let mut raw_metadata = Value::Null;
    let mut raw_wire_bytes = 0;
    for (id, limit, encoding) in [
        (1, contents.len(), None),
        (2, contents.len(), Some("zstd")),
        (3, 0, Some("zstd")),
        (4, 4, Some("zstd")),
    ] {
        let mut params = json!({ "path": path, "offset": offset, "limit": limit });
        if let Some(encoding) = encoding {
            params["encoding"] = json!(encoding);
        }
        write_frame(&mut stdin, Envelope::request(id, "session.read", params))
            .await
            .unwrap();
        let reply = read_frame(&mut stdout).await.unwrap().unwrap();
        let wire_bytes = encode_frame(reply.clone()).unwrap().len();
        let Envelope::Response {
            id: reply_id,
            result: Some(mut metadata),
            binary,
            error: None,
        } = reply
        else {
            panic!("session.read did not return a successful response");
        };
        assert_eq!(reply_id, id);
        assert_eq!(binary.len(), 1);
        let payload = &binary[0];
        let expected = &contents[offset..(offset + limit).min(contents.len())];
        assert_eq!(metadata["nextOffset"], offset + expected.len());
        assert_eq!(metadata["eof"], offset + expected.len() == contents.len());
        assert_eq!(metadata["fileSize"], contents.len());
        if encoding.is_some() {
            let metadata = metadata.as_object_mut().unwrap();
            assert_eq!(metadata.remove("encoding").unwrap(), "zstd");
            assert_eq!(metadata.remove("rawLength").unwrap(), expected.len());
            let start = Instant::now();
            let decoded = zstd::bulk::decompress(payload, expected.len()).unwrap();
            let elapsed = start.elapsed();
            assert_eq!(decoded, expected);
            if id == 2 {
                assert_eq!(Value::Object(metadata.clone()), raw_metadata);
                assert!(wire_bytes < raw_wire_bytes);
                println!(
                    "pilo-server stdio: raw={} B, zstd={} B ({:.2}%), decode={:.2} ms, bytes identical",
                    raw_wire_bytes,
                    wire_bytes,
                    wire_bytes as f64 / raw_wire_bytes as f64 * 100.0,
                    elapsed.as_secs_f64() * 1000.0,
                );
            }
            if id == 4 {
                let mut corrupted = payload.clone();
                *corrupted.last_mut().unwrap() ^= 1;
                assert!(
                    zstd::bulk::decompress(&corrupted, expected.len()).is_err(),
                    "a one-byte change in the frame went undetected"
                );
            }
        } else {
            assert_eq!(payload, expected);
            assert!(metadata.get("encoding").is_none());
            assert!(metadata.get("rawLength").is_none());
            raw_metadata = metadata;
            raw_wire_bytes = wire_bytes;
        }
    }
    drop(stdin);
    assert!(child.wait().await.unwrap().success());
    std::fs::remove_dir_all(agent_dir).unwrap();
}

#[tokio::test]
async fn file_links_use_the_server_filesystem_and_binary_transport() {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target")
        .join(format!("file-link-stdio-test-{}", std::process::id()));
    std::fs::create_dir_all(&base).unwrap();
    let report = base.join("报告 page.pdf");
    let document = b"%PDF-1.7\n\0\xff";
    std::fs::write(&report, document).unwrap();
    let source = base.join("source.rs");
    let text = "// 远程代码\nfn main() {}";
    std::fs::write(&source, text).unwrap();

    let mut child = Command::new(env!("CARGO_BIN_EXE_pilo-server"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    write_frame(&mut stdin, Envelope::request(1, "server.ping", Value::Null))
        .await
        .unwrap();
    let ping = read_frame(&mut stdout).await.unwrap().unwrap();
    let Envelope::Response {
        result: Some(ping),
        error: None,
        ..
    } = ping
    else {
        panic!("unexpected ping: {ping:?}");
    };
    assert!(
        ping["capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!("file_link.read"))
    );

    for (id, path, preview, expected) in [
        (2, &report, false, document.as_slice()),
        (3, &source, true, text.as_bytes()),
    ] {
        write_frame(
            &mut stdin,
            Envelope::request(
                id,
                "file_link.read",
                json!({ "path": path, "preview": preview }),
            ),
        )
        .await
        .unwrap();
        let response =
            tokio::time::timeout(std::time::Duration::from_secs(5), read_frame(&mut stdout))
                .await
                .unwrap()
                .unwrap()
                .unwrap();
        let Envelope::Response {
            id: response_id,
            result: Some(metadata),
            binary,
            error: None,
        } = response
        else {
            panic!("unexpected file link response: {response:?}");
        };
        assert_eq!(response_id, id);
        assert_eq!(
            metadata["path"],
            std::fs::canonicalize(path)
                .unwrap()
                .to_str()
                .unwrap()
                .replace('\\', "/")
        );
        assert_eq!(binary, vec![expected.to_vec()]);
    }
    write_frame(
        &mut stdin,
        Envelope::request(
            4,
            "file_link.read",
            json!({ "path": "relative.md", "preview": true }),
        ),
    )
    .await
    .unwrap();
    let response = read_frame(&mut stdout).await.unwrap().unwrap();
    assert!(
        matches!(response, Envelope::Response { id: 4, result: None, error: Some(_), ref binary } if binary.is_empty())
    );

    drop(stdin);
    let status = tokio::time::timeout(std::time::Duration::from_secs(5), child.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success());
    std::fs::remove_dir_all(base).unwrap();
}

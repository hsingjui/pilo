use std::{
    fmt::Write as _,
    fs::{self, File},
    io::{self, BufWriter, Write},
    path::Path,
};

use serde_json::{Value, json};

use super::MIB;

const STAMP: &str = "2026-01-01T12:00:00.000Z";

fn line(file: &mut impl Write, value: &Value) -> io::Result<u64> {
    let bytes = serde_json::to_vec(value)?;
    file.write_all(&bytes)?;
    file.write_all(b"\n")?;
    Ok(bytes.len() as u64 + 1)
}

fn tool_output(index: usize, seed: &mut u64) -> String {
    let mut output = String::new();
    let paths = [
        "src/session/history.rs",
        "src/storage/cache.rs",
        "tests/integration/connection.rs",
        "docs/session-journal.md",
    ];
    let states = [
        "resolved parent edge",
        "checked file timestamp",
        "loaded cached projection",
        "validated frame length",
    ];
    for row in 0..(80 + index % 140) {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        let path = paths[(*seed >> 20) as usize % paths.len()];
        let state = states[(*seed >> 28) as usize % states.len()];
        writeln!(
            output,
            "{path}:{}: {state}; duration={}us trace={:016x}",
            row + index % 43,
            *seed % 10_000,
            *seed
        )
        .unwrap();
    }
    output
}

pub(super) fn generate(directory: &Path) -> io::Result<()> {
    fs::create_dir(directory)?;
    // (Size, compaction distance from EOF, branch switch distance from EOF, fork provenance).
    for (case, (size, compaction, switch, forked)) in [
        (12, Some(2), None, false),
        (14, None, None, false),
        (20, Some(6), None, false),
        (24, Some(12), None, false),
        (38, Some(24), Some(8), true),
        (44, Some(26), None, false),
        (68, Some(50), None, false),
        (70, Some(2), Some(1), false),
    ]
    .into_iter()
    .enumerate()
    {
        let mut file = BufWriter::new(File::create(directory.join(format!("{case:02}.jsonl")))?);
        let mut header = json!({
            "type": "session", "version": 3, "id": format!("synthetic-{case}"),
            "cwd": "/workspace/demo", "timestamp": STAMP
        });
        if forked {
            header["parentSession"] = json!("synthetic-origin.jsonl");
        }
        let mut size_written = line(&mut file, &header)?;
        let mut previous = Value::Null;
        let mut early = Value::Null;
        let mut first_kept = None;
        let mut compacted = false;
        let mut switched = false;
        let mut seed = 19 + case as u64;
        for index in 0.. {
            if size_written >= size * MIB {
                break;
            }
            let id = format!("{index:08x}");
            if size_written <= 2 * MIB {
                early = json!(id);
            }
            if size_written <= size * MIB / 5 {
                first_kept = Some(id.clone());
            }
            let entry = if switch.is_some_and(|distance| size_written >= (size - distance) * MIB)
                && !switched
            {
                switched = true;
                json!({"type":"branch_summary", "id":id, "parentId":early, "fromId":previous,
                    "timestamp":STAMP, "summary":"Return to the initial implementation after an abandoned experiment."})
            } else if compaction.is_some_and(|distance| size_written >= (size - distance) * MIB)
                && !compacted
            {
                compacted = true;
                json!({"type":"compaction", "id":id, "parentId":previous,
                    "timestamp":STAMP, "summary":"Reviewed the source, exercised tests, and isolated regressions.",
                    "firstKeptEntryId":first_kept, "tokensBefore":90000})
            } else {
                let message = match index % 5 {
                    0 => json!({"role":"user", "timestamp":1767268800000u64,
                        "content":format!("Review the test results for work item {index}.")}),
                    1 => {
                        json!({"role":"assistant", "timestamp":1767268800000u64, "stopReason":"toolUse",
                        "content":[{"type":"thinking","thinking":"Compare the failing run with a clean baseline."},
                            {"type":"toolCall","id":format!("call-{index}"),"name":"bash",
                                "arguments":{"command":"cargo test -- --nocapture"}}]})
                    }
                    2 | 3 => {
                        json!({"role":"toolResult", "timestamp":1767268800000u64, "toolName":"bash",
                        "toolCallId":format!("call-{}", (index / 5) * 5 + 1),
                        "content":[{"type":"text","text":tool_output(index, &mut seed)}]})
                    }
                    _ => {
                        json!({"role":"assistant", "timestamp":1767268800000u64, "stopReason":"stop",
                        "content":[{"type":"text","text":format!("Reviewed run {index}; the output matches the expected branch behavior.")}]})
                    }
                };
                json!({"type":"message", "id":id, "parentId":previous, "timestamp":STAMP, "message":message})
            };
            size_written += line(&mut file, &entry)?;
            previous = json!(id);
        }
        file.flush()?;
    }
    Ok(())
}

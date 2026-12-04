//! Run with `cargo test --release -p pilo-runtime remote_history_benchmark::measure -- --ignored --nocapture`.
//! Set PILO_HISTORY_BENCH_DIR to a Pi sessions directory (default: ~/.pi/agent/sessions),
//! or PILO_HISTORY_BENCH_SYNTHETIC_DIR to a new directory to generate and measure synthetic data.
//! Optional: PILO_HISTORY_BENCH_MIN_BYTES (exclusive, default 10000000),
//! PILO_HISTORY_BENCH_MIB_PER_SEC (default 40), PILO_HISTORY_BENCH_RTT_MS (default 30).

use std::{
    env,
    fs::{self, File},
    hint::black_box,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::Instant,
};

use super::{HistoryParser, Value, active_branch_indices, parse_entry, project_branch};

#[path = "remote_history_benchmark_corpus.rs"]
mod corpus;

const MIB: u64 = 1024 * 1024;
const CHUNK: u64 = 16 * MIB;
const WINDOWS: [u64; 5] = [4, 8, 16, 32, 64];
const LEVELS: [i32; 3] = [1, 3, 6];

#[derive(Default)]
struct Transfer {
    bytes: u64,
    requests: u64,
}

impl Transfer {
    fn read(&mut self, file: &mut File, offset: u64, bytes: u64) -> io::Result<Vec<u8>> {
        file.seek(SeekFrom::Start(offset))?;
        let mut data = vec![0; bytes as usize];
        for chunk in data.chunks_mut(CHUNK as usize) {
            file.read_exact(chunk)?;
            self.bytes += chunk.len() as u64;
            self.requests += 1;
        }
        Ok(data)
    }
}

struct Link {
    mib_per_sec: f64,
    rtt_ms: f64,
}

impl Link {
    fn estimate(&self, local_ms: f64, transfer: &Transfer) -> f64 {
        local_ms
            + self.rtt_ms * transfer.requests as f64
            + 1000.0 * mib(transfer.bytes) / self.mib_per_sec
    }
}

fn mib(bytes: u64) -> f64 {
    bytes as f64 / MIB as f64
}

fn scan(data: &[u8], start: u64) -> (Vec<Value>, Vec<u64>) {
    let mut entries = Vec::new();
    let mut offsets = Vec::new();
    let mut images = Default::default();
    let mut offset = start;
    for (index, line) in data.split(|&byte| byte == b'\n').enumerate() {
        if let Some(entry) = parse_entry(line, offset, &mut images)
            && (start == 0 || index != 0 || entry.is_object())
        {
            entries.push(entry);
            offsets.push(offset);
        }
        offset += line.len() as u64 + 1;
    }
    (entries, offsets)
}

fn kind(entry: &Value) -> Option<&str> {
    entry.get("type").and_then(Value::as_str)
}

fn anchored_branch(entries: &[Value], from_start: bool) -> Option<Vec<usize>> {
    let mut branch = active_branch_indices(entries, None)?;
    if let Some(checkpoint) = branch
        .iter()
        .rposition(|&index| kind(&entries[index]) == Some("compaction"))
    {
        return Some(branch.split_off(checkpoint));
    }
    if !from_start
        || !entries
            .first()
            .is_some_and(|entry| kind(entry) == Some("session"))
    {
        return None;
    }
    // Pi's header is separate from the tree; the first tree entry has a null parent.
    let first_tree_entry = branch.iter().copied().find(|&idx| idx != 0);
    let reached_header = branch.first() == Some(&0) && entries[0].get("id").is_some();
    let reached_root =
        first_tree_entry.is_none_or(|idx| entries[idx].get("parentId").is_some_and(Value::is_null));
    (reached_header || reached_root).then_some(branch)
}

fn full_read(file: &mut File, size: u64, transfer: &mut Transfer) -> io::Result<()> {
    let mut parser = HistoryParser::default();
    let mut offset = 0;
    while offset < size {
        let data = transfer.read(file, offset, CHUNK.min(size - offset))?;
        parser.push(&data);
        offset += data.len() as u64;
    }
    black_box(parser.finish());
    Ok(())
}

fn tail_read(file: &mut File, size: u64, transfer: &mut Transfer) -> io::Result<Option<u64>> {
    for window in WINDOWS {
        let bytes = window * MIB;
        if bytes >= size {
            break;
        }
        let start = size - bytes;
        let (mut entries, _) = scan(&transfer.read(file, start, bytes)?, start);
        if let Some(branch) = anchored_branch(&entries, false) {
            black_box(project_branch(
                &mut entries,
                &branch,
                Default::default(),
                None,
                false,
                false,
            ));
            return Ok(Some(window));
        }
    }
    full_read(file, size, transfer)?;
    Ok(None)
}

#[derive(Default)]
struct BranchProfile {
    earliest_mib: Option<f64>,
    fork_header: bool,
    has_switch: bool,
    active_switch: bool,
    crosses: [bool; 3],
}

fn profile_branch(data: &[u8]) -> BranchProfile {
    let (entries, offsets) = scan(data, 0);
    let switch = |entry: &Value| matches!(kind(entry), Some("fork" | "branch_summary"));
    let branch = active_branch_indices(&entries, None).unwrap_or_default();
    let size = data.len() as u64;
    let mut profile = BranchProfile {
        earliest_mib: branch
            .iter()
            .copied()
            .filter(|&idx| kind(&entries[idx]) != Some("session"))
            .map(|idx| mib(size - offsets[idx]))
            .reduce(f64::max),
        fork_header: entries.first().is_some_and(|entry| {
            kind(entry) == Some("session")
                && entry
                    .get("parentSession")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
        }),
        has_switch: entries.iter().any(switch),
        active_switch: branch.iter().any(|&idx| switch(&entries[idx])),
        ..Default::default()
    };
    for edge in branch.windows(2) {
        let [parent, child] = [edge[0], edge[1]];
        if switch(&entries[child])
            && entries[parent].get("id").and_then(Value::as_str).is_some()
            && entries[parent].get("id") == entries[child].get("parentId")
        {
            for (crosses, window) in profile.crosses.iter_mut().zip(WINDOWS) {
                let start = size.saturating_sub(window * MIB);
                *crosses |= offsets[parent] < start && offsets[child] >= start;
            }
        }
    }
    profile
}

#[derive(Default)]
struct Compression {
    bytes: u64,
    encode_sec: f64,
    decode_sec: f64,
}

fn compress(data: &[u8], level: i32) -> io::Result<Compression> {
    let mut result = Compression::default();
    for chunk in data.chunks(CHUNK as usize) {
        let start = Instant::now();
        let compressed = zstd::bulk::compress(chunk, level)?;
        result.encode_sec += start.elapsed().as_secs_f64();
        let start = Instant::now();
        let restored = zstd::bulk::decompress(&compressed, chunk.len())?;
        result.decode_sec += start.elapsed().as_secs_f64();
        assert!(restored == chunk, "zstd round trip changed bytes");
        result.bytes += compressed.len() as u64;
    }
    Ok(result)
}

fn sessions(directory: &Path, min_bytes: u64, files: &mut Vec<(PathBuf, u64)>) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            sessions(&path, min_bytes, files)?;
        } else if kind.is_file() && path.extension().is_some_and(|ext| ext == "jsonl") {
            let size = entry.metadata()?.len();
            if size > min_bytes {
                files.push((path, size));
            }
        }
    }
    Ok(())
}

fn number<T: std::str::FromStr>(key: &str, default: T) -> T {
    env::var(key).map_or(default, |raw| {
        raw.parse()
            .unwrap_or_else(|_| panic!("invalid {key}: {raw}"))
    })
}

fn percentile(samples: &mut [f64], rank: usize) -> f64 {
    samples.sort_by(f64::total_cmp);
    samples[(samples.len() * rank).div_ceil(100) - 1]
}

#[test]
#[ignore = "reads a persistent Pi session corpus; see module docs for inputs"]
fn measure() -> io::Result<()> {
    let synthetic = env::var_os("PILO_HISTORY_BENCH_SYNTHETIC_DIR");
    let directory = if let Some(path) = &synthetic {
        let directory = PathBuf::from(path);
        corpus::generate(&directory)?;
        directory
    } else {
        env::var_os("PILO_HISTORY_BENCH_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(
                    env::var_os("HOME")
                        .or_else(|| env::var_os("USERPROFILE"))
                        .expect("set PILO_HISTORY_BENCH_DIR"),
                )
                .join(".pi/agent/sessions")
            })
    };
    let min_bytes = number("PILO_HISTORY_BENCH_MIN_BYTES", 10_000_000);
    let link = Link {
        mib_per_sec: number("PILO_HISTORY_BENCH_MIB_PER_SEC", 40.0),
        rtt_ms: number("PILO_HISTORY_BENCH_RTT_MS", 30.0),
    };
    assert!(link.mib_per_sec.is_finite() && link.mib_per_sec > 0.0);
    assert!(link.rtt_ms.is_finite() && link.rtt_ms >= 0.0);
    let mut files = Vec::new();
    sessions(&directory, min_bytes, &mut files)?;
    files.sort_unstable();
    assert!(
        !files.is_empty(),
        "no .jsonl files > {min_bytes} bytes in {}",
        directory.display()
    );
    let n = files.len();
    println!(
        "Corpus: {} ({n} sessions > {min_bytes} bytes)",
        if synthetic.is_some() {
            "SYNTHETIC; not Pi user data"
        } else {
            "Pi JSONL directory"
        }
    );
    println!(
        "First screen model: measured local read + parse/project + {:.1} ms per request + transfer at {:.1} MiB/s; size known, no metadata lookup, rendering, or background refill.",
        link.rtt_ms, link.mib_per_sec
    );
    println!(
        "Requests cap at 16 MiB; retries re-read the tail and discard a clipped first line. Full fallback when W >= file size or after 64 MiB."
    );
    println!(
        "Comparisons use a single local sample per path per file (full first; no disk cache control). Session numbers follow sorted paths; real filenames are not printed."
    );
    println!(
        "| # | MiB | First tail hit (MiB) | Full MiB / RPCs | Tail MiB / RPCs | Full ms (local / model) | Tail ms (local / model) | zstd 3 wire/raw |"
    );
    println!("|---:|---:|:---|---:|---:|---:|---:|---:|");
    let mut fixed = [0; 3];
    let mut retry = [0; WINDOWS.len() + 1];
    let mut full_times = Vec::new();
    let mut tail_times = Vec::new();
    let mut profiles = Vec::new();
    let mut raw = 0;
    let mut compressed = LEVELS.map(|_| Compression::default());
    for (index, (path, size)) in files.into_iter().enumerate() {
        let mut file = File::open(path)?;
        let mut full = Transfer::default();
        let start = Instant::now();
        full_read(&mut file, size, &mut full)?;
        let full_ms = start.elapsed().as_secs_f64() * 1000.0;
        let mut tail = Transfer::default();
        let start = Instant::now();
        let hit = tail_read(&mut file, size, &mut tail)?;
        let tail_ms = start.elapsed().as_secs_f64() * 1000.0;
        let full_estimate = link.estimate(full_ms, &full);
        let tail_estimate = link.estimate(tail_ms, &tail);
        full_times.push(full_estimate);
        tail_times.push(tail_estimate);
        retry[hit
            .and_then(|window| WINDOWS.iter().position(|&w| w == window))
            .unwrap_or(WINDOWS.len())] += 1;

        let data = Transfer::default().read(&mut file, 0, size)?;
        for (hits, window) in fixed.iter_mut().zip(WINDOWS) {
            let offset = size.saturating_sub(window * MIB);
            let (entries, _) = scan(&data[offset as usize..], offset);
            *hits += usize::from(anchored_branch(&entries, offset == 0).is_some());
        }
        profiles.push(profile_branch(&data));
        raw += size;
        let mut level_three = 0;
        for (level, totals) in LEVELS.into_iter().zip(&mut compressed) {
            let result = compress(&data, level)?;
            totals.bytes += result.bytes;
            totals.encode_sec += result.encode_sec;
            totals.decode_sec += result.decode_sec;
            if level == 3 {
                level_three = result.bytes;
            }
        }
        let label = hit.map_or_else(|| "full fallback".to_owned(), |value| value.to_string());
        println!(
            "| {} | {:.2} | {label} | {:.2} / {} | {:.2} / {} | {full_ms:.1} / {full_estimate:.1} | {tail_ms:.1} / {tail_estimate:.1} | {:.1}% |",
            index + 1,
            mib(size),
            mib(full.bytes),
            full.requests,
            mib(tail.bytes),
            tail.requests,
            100.0 * level_three as f64 / size as f64
        );
    }
    println!("\n| Window (MiB) | Fixed window determinable | First hit in doubling sequence |");
    println!("|:---|---:|---:|");
    let fraction = |count| format!("{count}/{n} ({:.1}%)", 100.0 * count as f64 / n as f64);
    for (index, window) in WINDOWS.into_iter().enumerate() {
        let determinable = fixed
            .get(index)
            .map_or_else(|| "—".to_owned(), |&hits| fraction(hits));
        println!("| {window} | {determinable} | {} |", fraction(retry[index]));
    }
    println!("| Full fallback | — | {} |", fraction(retry[WINDOWS.len()]));
    println!("\n| First screen (modeled ms) | p50 | p95 |");
    println!("|:---|---:|---:|");
    for (label, times) in [
        ("Full sequential", &mut full_times),
        ("Tail-first", &mut tail_times),
    ] {
        println!(
            "| {label} | {:.1} | {:.1} |",
            percentile(times, 50),
            percentile(times, 95)
        );
    }

    println!(
        "\n| zstd level (16 MiB frames) | Wire / raw MiB | Wire/raw | Encode elapsed ms | Encode MB/s | Decode elapsed ms | Decode MB/s |"
    );
    println!("|---:|---:|---:|---:|---:|---:|---:|");
    let raw_mb = raw as f64 / 1_000_000.0;
    for (level, totals) in LEVELS.into_iter().zip(compressed) {
        println!(
            "| {level} | {:.2} / {:.2} | {:.1}% | {:.1} | {:.1} | {:.1} | {:.1} |",
            mib(totals.bytes),
            mib(raw),
            100.0 * totals.bytes as f64 / raw as f64,
            1000.0 * totals.encode_sec,
            raw_mb / totals.encode_sec,
            1000.0 * totals.decode_sec,
            raw_mb / totals.decode_sec
        );
    }

    println!(
        "\nBranch profile: earliest active entry excludes the header and includes pre-compaction ancestry. A crossing has an active fork/branch_summary entry inside W whose direct parent is outside W. Pi fork provenance in a header does not itself identify a parent edge."
    );
    println!(
        "| # | Earliest active entry (MiB from EOF) | Header parentSession | Any switch marker | Active switch marker | Switch parent crosses W (MiB) |"
    );
    println!("|---:|---:|:---:|:---:|:---:|:---|");
    for (index, profile) in profiles.iter().enumerate() {
        let earliest = profile
            .earliest_mib
            .map_or_else(|| "—".to_owned(), |v| format!("{v:.2}"));
        let crossing = profile
            .crosses
            .into_iter()
            .zip(WINDOWS)
            .filter(|&(crosses, _)| crosses)
            .map(|(_, window)| window.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        println!(
            "| {} | {earliest} | {} | {} | {} | {} |",
            index + 1,
            profile.fork_header,
            profile.has_switch,
            profile.active_switch,
            if crossing.is_empty() {
                "—"
            } else {
                &crossing
            }
        );
    }
    let marked = profiles.iter().filter(|p| p.has_switch).count();
    let active = profiles.iter().filter(|p| p.active_switch).count();
    let forked = profiles.iter().filter(|p| p.fork_header).count();
    println!(
        "Header parentSession: {}; any switch marker: {}; active switch marker: {}.",
        fraction(forked),
        fraction(marked),
        fraction(active)
    );
    for (index, window) in WINDOWS.into_iter().take(3).enumerate() {
        let crossing = profiles
            .iter()
            .filter(|profile| profile.crosses[index])
            .count();
        println!(
            "W={window} MiB switch crossing: {} ({crossing}/{active} with active switch markers).",
            fraction(crossing)
        );
    }
    Ok(())
}

#[test]
fn anchors_must_be_on_the_active_branch() {
    let data = br#"discarded partial line
{"type":"compaction","id":"old","parentId":"missing"}
{"type":"message","id":"a","parentId":"old"}
{"type":"branch_summary","id":"skip","parentId":"earlier"}
"#;
    let (entries, _) = scan(data, 1);
    assert!(anchored_branch(&entries, false).is_none());
    assert_eq!(anchored_branch(&entries[..2], false), Some(vec![0, 1]));
    let (aligned, _) = scan(br#"{"type":"compaction","id":"c"}"#, 12);
    assert_eq!(anchored_branch(&aligned, false), Some(vec![0]));
}

#[test]
fn full_window_can_anchor_at_header_but_not_a_broken_chain() {
    for header in [r#"{"type":"session","id":"pi"}"#, r#"{"type":"session"}"#] {
        let contents =
            format!("{header}\n{{\"type\":\"message\",\"id\":\"root\",\"parentId\":null}}\n");
        let (mut entries, _) = scan(contents.as_bytes(), 0);
        assert!(anchored_branch(&entries, true).is_some());
        entries[1]["parentId"] = Value::from("missing");
        assert!(anchored_branch(&entries, true).is_none());
    }
}

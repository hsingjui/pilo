//! Canonical Pi private extension marker identifiers (`pilo.<channel>.v<N>`)
//! and centralized parsing, including one-release-cycle compatibility for
//! legacy `pilo-model-catalog:*` markers emitted by older remote servers.

pub const STREAM_GUARD: &str = "pilo.stream-guard.v1";
pub const TURN_COMPLETED: &str = "pilo.turn-completed.v1";
pub const STALL_QUEUE_BARRIER: &str = "pilo.stall-queue-barrier.v1";
pub const CACHE_KEEP_ALIVE: &str = "pilo.cache-keep-alive.v1";
pub const NEXT_PROMPT: &str = "pilo.next-prompt.v1";
pub const NEXT_PROMPT_READY: &str = "pilo.next-prompt.ready.v1";
pub const MODEL_CATALOG: &str = "pilo.model-catalog.v1";
pub const MODEL_CATALOG_ERROR: &str = "pilo.model-catalog-error.v1";

pub const LEGACY_MODEL_CATALOG: &str = "pilo-model-catalog:v1";
pub const LEGACY_MODEL_CATALOG_ERROR: &str = "pilo-model-catalog:error";

pub const ALL_MARKERS: &[(&str, &str)] = &[
    ("STREAM_GUARD", STREAM_GUARD),
    ("TURN_COMPLETED", TURN_COMPLETED),
    ("STALL_QUEUE_BARRIER", STALL_QUEUE_BARRIER),
    ("CACHE_KEEP_ALIVE", CACHE_KEEP_ALIVE),
    ("NEXT_PROMPT", NEXT_PROMPT),
    ("NEXT_PROMPT_READY", NEXT_PROMPT_READY),
    ("MODEL_CATALOG", MODEL_CATALOG),
    ("MODEL_CATALOG_ERROR", MODEL_CATALOG_ERROR),
];

fn is_valid_channel(channel: &str) -> bool {
    !channel.is_empty()
        && channel
            .split('.')
            .all(|segment| is_valid_segment(segment.as_bytes()))
}

fn is_valid_segment(bytes: &[u8]) -> bool {
    let is_alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    !bytes.is_empty()
        && is_alnum(bytes[0])
        && is_alnum(bytes[bytes.len() - 1])
        && bytes.iter().all(|&b| is_alnum(b) || b == b'-')
}

pub fn parse_marker(s: &str) -> Option<(&str, u32)> {
    match s {
        LEGACY_MODEL_CATALOG => return Some(("model-catalog", 1)),
        LEGACY_MODEL_CATALOG_ERROR => return Some(("model-catalog-error", 1)),
        _ => {}
    }
    let rest = s.strip_prefix("pilo.")?;
    let (channel, version_str) = rest.rsplit_once(".v")?;
    if !is_valid_channel(channel) {
        return None;
    }
    if version_str.is_empty()
        || version_str.starts_with('0')
        || !version_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let version = version_str.parse::<u32>().ok()?;
    Some((channel, version))
}

pub fn matches_marker(s: &str, canonical: &str) -> bool {
    if s == canonical {
        return true;
    }
    match (parse_marker(s), parse_marker(canonical)) {
        (Some(parsed), Some(expected)) => parsed == expected,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    struct Fixture {
        markers: BTreeMap<String, String>,
        legacy: BTreeMap<String, String>,
        #[serde(rename = "parseCases")]
        parse_cases: Vec<ParseCase>,
    }

    #[derive(Deserialize)]
    struct ParseCase {
        input: String,
        expected: Option<ExpectedMarker>,
    }

    #[derive(Deserialize)]
    struct ExpectedMarker {
        channel: String,
        version: u32,
    }

    #[test]
    fn marker_table_and_parser_match_shared_fixture() {
        let fixture: Fixture =
            serde_json::from_str(include_str!("../../../tests/fixtures/pilo-markers.json"))
                .expect("valid pilo-markers fixture");

        let rust_markers: BTreeMap<String, String> = ALL_MARKERS
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        assert_eq!(rust_markers, fixture.markers);

        assert_eq!(
            fixture.legacy.get("MODEL_CATALOG").map(String::as_str),
            Some(LEGACY_MODEL_CATALOG)
        );
        assert_eq!(
            fixture
                .legacy
                .get("MODEL_CATALOG_ERROR")
                .map(String::as_str),
            Some(LEGACY_MODEL_CATALOG_ERROR)
        );

        for case in &fixture.parse_cases {
            let actual = parse_marker(&case.input);
            let expected = case
                .expected
                .as_ref()
                .map(|expected| (expected.channel.as_str(), expected.version));
            assert_eq!(actual, expected, "input={:?}", case.input);
        }

        assert!(matches_marker(MODEL_CATALOG, MODEL_CATALOG));
        assert!(matches_marker(LEGACY_MODEL_CATALOG, MODEL_CATALOG));
        assert!(matches_marker(
            LEGACY_MODEL_CATALOG_ERROR,
            MODEL_CATALOG_ERROR
        ));
        assert!(!matches_marker(LEGACY_MODEL_CATALOG, MODEL_CATALOG_ERROR));
        assert!(!matches_marker("unrelated", MODEL_CATALOG));
    }
}

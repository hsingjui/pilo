mod cache;
mod disk;
mod images;
mod incremental;
mod parser;
mod parser_fields;
mod parser_projection;
mod parser_stats;
mod reader;
mod serialize;
mod transcript;
mod types;

pub(crate) use transcript::{
    TranscriptBase, empty_transcript_history, read_transcript_history, record_transcript_base,
};

#[cfg(test)]
pub(crate) use cache::cache_key;
pub(crate) use cache::{SessionFileFingerprint, SessionHistoryCache};
pub use images::read_history_image_bytes;
pub(crate) use reader::{
    PredictionFingerprint, RemoteTranscriptBase, prediction_fingerprint,
    read_remote_transcript_history, record_remote_transcript_base,
};
pub use reader::{read_history_json, read_history_window_json};

pub(crate) fn project_temporary_history(
    pages: impl IntoIterator<Item = Vec<u8>>,
    window: crate::transcript::TranscriptWindow,
    leaf: Option<String>,
    followed_by_user: bool,
) -> Result<serde_json::Value, String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hash = DefaultHasher::new();
    leaf.hash(&mut hash);
    let mut parser = parser::HistoryParser::default();
    parser.push(b"{\"type\":\"session\",\"id\":\"temporary\"}\n");
    for page in pages {
        parser.push(&page);
    }
    let mut history = parser.finish_window(followed_by_user);
    for event in &mut history.events {
        if let types::ConversationEventDto::UserMessageStart { images, .. } = event {
            for image in images {
                image.id.insert_str(0, TEMPORARY_IMAGE_PREFIX);
            }
        }
    }
    transcript::serialize_windowed_projection(
        history,
        window,
        Some(cache::SessionFileFingerprint {
            file_size: 0,
            file_mtime_ns: hash.finish(),
        }),
    )
}

pub(crate) const TEMPORARY_IMAGE_PREFIX: &str = "temporary:";
pub(crate) use images::extract_history_image_bytes;

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) fn full_history_snapshot_for_test(bytes: &[u8]) -> serde_json::Value {
    let (history, _) = serialize::serialize_windowed_history(parser::parse_history(bytes)).unwrap();
    serde_json::from_slice(&serialize::serialize_history_response(&history, None)).unwrap()
}

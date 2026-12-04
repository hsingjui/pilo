use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::PathBuf,
};

use pilo_protocol::BuiltinExtension;
use pilo_shared::runtime_directory;

const SOURCES: &[(&str, &str)] = &[
    ("markers.js", include_str!("../extensions/markers.js")),
    (
        "cache-keep-alive.js",
        include_str!("../extensions/cache-keep-alive.js"),
    ),
    (
        "next-prompt.js",
        include_str!("../extensions/next-prompt.js"),
    ),
    (
        "ssh-workspace.js",
        include_str!("../extensions/ssh-workspace.js"),
    ),
    (
        "stream-guard.js",
        include_str!("../extensions/stream-guard.js"),
    ),
    (
        "model-catalog.js",
        include_str!("../extensions/model-catalog.js"),
    ),
    (
        TRANSCRIPT_HISTORY,
        include_str!("../extensions/transcript-history.js"),
    ),
];

pub(crate) const TRANSCRIPT_HISTORY: &str = "transcript-history.js";

pub(crate) fn deploy() -> io::Result<PathBuf> {
    let dir = runtime_directory()?.join("extensions");
    fs::create_dir_all(&dir)?;
    for &(name, source) in SOURCES {
        let path = dir.join(name);
        match fs::read(&path) {
            Ok(bytes) if bytes == source.as_bytes() => continue,
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        // A same-directory replacement never exposes a partially written script.
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_nanos();
        let temporary = dir.join(format!(".{name}.{}.{nonce}.tmp", std::process::id()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            file.write_all(source.as_bytes())?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temporary, &path)
        })();
        let _ = fs::remove_file(&temporary);
        result?;
    }
    fs::canonicalize(dir)
}

pub(crate) fn filename(extension: &BuiltinExtension) -> &'static str {
    match extension {
        BuiltinExtension::NextPrompt => "next-prompt.js",
        BuiltinExtension::CacheKeepAlive => "cache-keep-alive.js",
        BuiltinExtension::StreamGuard => "stream-guard.js",
        BuiltinExtension::ModelCatalog => "model-catalog.js",
        BuiltinExtension::SshWorkspace { .. } => "ssh-workspace.js",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_include_markers_module_alongside_extensions() {
        assert!(SOURCES.iter().any(|&(name, _)| name == "markers.js"));
        for extension in [
            BuiltinExtension::NextPrompt,
            BuiltinExtension::CacheKeepAlive,
            BuiltinExtension::StreamGuard,
            BuiltinExtension::ModelCatalog,
        ] {
            let file = filename(&extension);
            assert!(
                SOURCES.iter().any(|&(name, _)| name == file),
                "missing source for {file}"
            );
        }
    }
}

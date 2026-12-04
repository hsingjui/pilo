use std::path::Path;

pub const MAX_PREVIEW_BYTES: u64 = 1024 * 1024;

pub fn check_system_extension(path: &Path) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .trim_end_matches([' ', '.']);
    let extension = Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    // Unknown extensions can have executable associations (for example Windows .wsb).
    if !matches!(
        extension.as_str(),
        "html"
            | "htm"
            | "pdf"
            | "txt"
            | "md"
            | "markdown"
            | "csv"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "bmp"
            | "ico"
            | "tif"
            | "tiff"
            | "avif"
    ) {
        return Err(
            "only supported document types can be opened by file links; preview code instead"
                .to_owned(),
        );
    }
    Ok(())
}

pub fn check_system_header(header: &[u8]) -> Result<(), String> {
    if header.starts_with(b"MZ")
        || header.starts_with(b"\x7fELF")
        || header.starts_with(b"#!")
        || matches!(
            header,
            [0xfe, 0xed, 0xfa, 0xce | 0xcf]
                | [0xce | 0xcf, 0xfa, 0xed, 0xfe]
                | [0xca, 0xfe, 0xba, 0xbe]
        )
    {
        return Err("executables and scripts cannot be opened by file links".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_open_only_allows_known_document_extensions() {
        for name in [
            "report.HTML",
            "report.htm",
            "document.pdf",
            "photo.png",
            "notes.txt",
        ] {
            assert!(check_system_extension(Path::new(name)).is_ok(), "{name}");
        }
        for name in [
            "sandbox.wsb",
            "sandbox.WSB",
            "sandbox.wsb .",
            "unknown.custom",
            "no-extension",
            "macro.docm",
            "image.svg",
        ] {
            assert!(check_system_extension(Path::new(name)).is_err(), "{name}");
        }
    }
}

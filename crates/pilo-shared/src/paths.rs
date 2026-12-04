use std::borrow::Cow;

/// Removes the Windows verbatim prefix from drive and UNC paths without changing
/// the remaining separators or case. Other namespaces have no ordinary equivalent.
pub fn strip_verbatim(path: &str) -> Cow<'_, str> {
    let separator = |byte| matches!(byte, b'\\' | b'/');
    let [first, second, b'?', fourth, rest @ ..] = path.as_bytes() else {
        return Cow::Borrowed(path);
    };
    if !separator(*first) || !separator(*second) || !separator(*fourth) {
        return Cow::Borrowed(path);
    }
    match rest {
        [_, _, _, sep, ..] if rest[..3].eq_ignore_ascii_case(b"UNC") && separator(*sep) => {
            Cow::Owned(format!("{}{}", &path[..2], &path[8..]))
        }
        [drive, b':', sep, ..] if drive.is_ascii_alphabetic() && separator(*sep) => {
            Cow::Borrowed(&path[4..])
        }
        _ => Cow::Borrowed(path),
    }
}

/// Normalizes a Windows path for comparison only, not for display or external programs.
pub fn windows_compare_key(path: &str) -> String {
    strip_verbatim(path).replace('\\', "/").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_windows_path_cases() {
        for line in include_str!("../../../tests/fixtures/windows-path-cases.tsv").lines() {
            let columns = line.split('\t').collect::<Vec<_>>();
            let [input, stripped, key] = columns[..] else {
                panic!("invalid case: {line:?}");
            };
            assert_eq!(strip_verbatim(input), stripped, "input={input:?}");
            assert_eq!(windows_compare_key(input), key, "input={input:?}");
        }
    }
}

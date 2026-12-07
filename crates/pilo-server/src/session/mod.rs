mod activity;
mod index;
mod io;
mod search;
mod watch;

use std::path::PathBuf;

use pilo_shared::paths::strip_verbatim;

pub(crate) use activity::session_activity;
pub(crate) use index::session_scan;
pub(crate) use io::{session_delete, session_discover, session_read};
pub(crate) use search::session_search;
pub(crate) use watch::{session_watch_start, session_watch_stop};

#[cfg(test)]
pub(crate) use index::{
    SESSION_INDEX_HEADER_BYTES, SESSION_INDEX_PREFIX_STAGES, SESSION_INDEX_TAIL_BYTES,
    SessionIndexSummary, scan_index, summarize_index_bytes,
};
#[cfg(test)]
pub(crate) use watch::{collect_session_change_paths, is_session_change};

/// Pi 的会话目录名由项目 cwd 编码而来。Windows 的 `fs::canonicalize` 会返回
/// `\\?\C:\...` 形式的 verbatim 路径，不去掉前缀就会拼出含 `?` 的非法目录名，
/// `read_dir` 直接以 ERROR_INVALID_NAME(os error 123) 失败：会话列表、搜索、
/// 文件监听和外部活动探测会一起失效。
fn session_dir_key(project: &str) -> String {
    let normalized = strip_verbatim(project.trim());
    // Pi removes one leading separator, including for UNC paths.
    let normalized = normalized
        .strip_prefix('/')
        .or_else(|| normalized.strip_prefix('\\'))
        .unwrap_or(&normalized);
    format!("--{}--", normalized.replace(['/', '\\', ':'], "-"))
}

fn agent_dir() -> Option<PathBuf> {
    std::env::var_os("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".pi").join("agent"))
        })
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|home| PathBuf::from(home).join(".pi").join("agent"))
        })
}

#[cfg(test)]
mod tests {
    use super::{session_dir_key, strip_verbatim};

    #[test]
    fn verbatim_windows_paths_lose_their_prefix() {
        for (input, expected) in [
            (r"\\?\E:\my_projects\pilo", r"E:\my_projects\pilo"),
            (r"\\?\UNC\server\share\code", r"\\server\share\code"),
            (r"E:\my_projects\pilo", r"E:\my_projects\pilo"),
            ("/root/code/pilo", "/root/code/pilo"),
            ("", ""),
        ] {
            assert_eq!(strip_verbatim(input), expected, "input={input}");
        }
    }

    #[test]
    fn session_directory_keys_match_pi_for_drive_unc_and_posix_paths() {
        for (project, expected) in [
            (r"D:\work", "--D--work--"),
            ("D:/work", "--D--work--"),
            (r"\\?\E:\my_projects\pilo", "--E--my_projects-pilo--"),
            (r"\\?\UNC\server\share\code", "---server-share-code--"),
            (r"\\host\share\work", "---host-share-work--"),
            ("//host/share/work", "---host-share-work--"),
            ("/home/user/work", "--home-user-work--"),
            (" /home/user/work ", "--home-user-work--"),
            ("/", "----"),
        ] {
            assert_eq!(session_dir_key(project), expected, "project={project:?}");
        }
    }
}

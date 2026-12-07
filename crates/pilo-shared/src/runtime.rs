use std::{
    io::{self, Read},
    path::{Path, PathBuf},
};

pub const STDERR_INFO_PREFIX: &str = "[pilo-info] ";
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Never default to the executable directory: installed resources may be read-only.
pub fn runtime_directory() -> io::Result<PathBuf> {
    if let Some(root) = std::env::var_os("PILO_SERVER_RUNTIME_DIR") {
        let root = PathBuf::from(root);
        if !root.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Pilo runtime directory must be absolute",
            ));
        }
        return Ok(root);
    }
    #[cfg(windows)]
    let cache = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(windows))]
    let cache = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")));
    cache
        .map(|cache| {
            let app = if cfg!(debug_assertions) {
                "pilo-dev"
            } else {
                "pilo"
            };
            cache.join(app).join("server")
        })
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "Pilo runtime cache directory is unavailable",
            )
        })
}

pub fn binary_fingerprint(path: &Path) -> io::Result<String> {
    const FNV_OFFSET: u64 = 0xcbf29ce484222325;
    const FNV_PRIME: u64 = 0x100000001b3;

    let mut file = std::fs::File::open(path)?;
    let mut hash = FNV_OFFSET;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        for byte in &buffer[..read] {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(FNV_PRIME);
        }
    }
    Ok(format!("{hash:016x}"))
}

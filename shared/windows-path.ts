export function strip_verbatim(path: string): string {
	return path.replace(
		/^([\\/]{2})\?[\\/](?:(unc)[\\/]|(?=[a-z]:[\\/]))/i,
		(_, root: string, unc: string | undefined) => (unc ? root : ""),
	);
}

export function windows_compare_key(path: string): string {
	return strip_verbatim(path).replaceAll("\\", "/").toLowerCase();
}

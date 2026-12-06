import type { GitFileStatus } from "@shared/api/git-types";

export type DiffSection = "staged" | "unstaged";

export interface DiffSelection {
	path: string;
	staged: boolean;
}

export interface ParsedDiffLine {
	kind: "meta" | "hunk" | "add" | "del" | "context";
	oldNum?: number;
	newNum?: number;
	text: string;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const MAX_DIFF_LINES = 4_000;

export function parseDiffLines(diff: string): {
	lines: ParsedDiffLine[];
	truncated: boolean;
} {
	const raw = diff.split(/\r\n|\r|\n/);
	const truncated = raw.length > MAX_DIFF_LINES;
	const slice = truncated ? raw.slice(0, MAX_DIFF_LINES) : raw;
	const parsed: ParsedDiffLine[] = [];
	let oldLine = 0;
	let newLine = 0;
	let inHunk = false;

	for (const line of slice) {
		const hunk = HUNK_RE.exec(line);
		if (hunk) {
			oldLine = Number(hunk[1]);
			newLine = Number(hunk[2]);
			inHunk = true;
			parsed.push({ kind: "hunk", text: line });
			continue;
		}
		if (!inHunk) {
			if (
				line.startsWith("diff --git") ||
				line.startsWith("index ") ||
				line.startsWith("--- ") ||
				line.startsWith("+++ ") ||
				line.startsWith("new file") ||
				line.startsWith("deleted file") ||
				line.startsWith("rename ") ||
				line.startsWith("Binary files")
			) {
				parsed.push({ kind: "meta", text: line });
			} else if (line) {
				parsed.push({ kind: "context", text: line });
			}
			continue;
		}
		if (line.startsWith("+")) {
			parsed.push({ kind: "add", newNum: newLine++, text: line });
		} else if (line.startsWith("-")) {
			parsed.push({ kind: "del", oldNum: oldLine++, text: line });
		} else if (line.startsWith("\\")) {
			parsed.push({ kind: "meta", text: line });
		} else {
			parsed.push({
				kind: "context",
				oldNum: oldLine++,
				newNum: newLine++,
				text: line,
			});
		}
	}
	return { lines: parsed, truncated };
}

export function gitStatusBadge(
	file: GitFileStatus,
	section: DiffSection,
): {
	code: string;
	className: string;
} {
	const code =
		section === "staged"
			? file.indexStatus.trim() || "M"
			: file.untracked
				? "U"
				: file.worktreeStatus.trim() || "M";
	if (code === "A" || code === "U" || code === "?") {
		return {
			code: code === "?" ? "U" : code,
			className: "text-status-success",
		};
	}
	if (code === "D") {
		return { code, className: "text-destructive" };
	}
	if (code === "R" || code === "C") {
		return { code, className: "text-primary" };
	}
	return { code, className: "text-status-warning" };
}

import { t } from "../../../app/shell/i18n";
import type { PendingExtensionDialog } from "../remote/web-extension-ui";

export interface ParsedOptionRow {
	value: string;
	label: string;
	description?: string;
}

export interface ParsedPreview {
	index: number;
	label: string;
	text: string;
}

export function parseExtensionPrompt(
	request: PendingExtensionDialog["request"],
) {
	const [heading = "", ...titleLines] = (request.title ?? "")
		.trim()
		.split(/\r?\n/);
	const promptHeading =
		request.method === "select" || request.method === "input"
			? /^\[([^\]]+)\]\s+(.+)$/.exec(heading)
			: null;
	const titleBody = titleLines.join("\n").trim();
	const [details = "", ...previewParts] =
		request.method === "select"
			? titleBody.split(/^--- (\d+\. .+) preview ---\n/m)
			: [titleBody];

	const previews: ParsedPreview[] = [];
	for (let i = 0; i < previewParts.length; i += 2) {
		const label = previewParts[i];
		const rawText = (previewParts[i + 1] ?? "").trimEnd();
		const fence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1[ \t]*)?$/.exec(
			rawText,
		);
		previews.push({
			index: Number.parseInt(label, 10) - 1,
			label,
			text: fence?.[2] ?? rawText,
		});
	}

	const optionRows: ParsedOptionRow[] =
		request.method === "select"
			? request.options.map((value, index) => {
					const parts = value.startsWith(`${index + 1}. `)
						? /^(.+?) — ([\s\S]+)$/.exec(value)
						: null;
					return {
						value,
						label: parts?.[1] ?? value,
						description: parts?.[2],
					};
				})
			: [];

	return {
		badge: promptHeading?.[1] ?? null,
		heading: promptHeading?.[2] ?? (heading || t("chat.extensionPromptTitle")),
		details: details.trim(),
		previews,
		optionRows,
	};
}

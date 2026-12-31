import type { ToolCallActivity } from "@shared/chat/chat-activity-types";
import { isRecord } from "@shared/chat/chat-tool-result";
import { isChatTodoTool } from "@shared/chat/chat-todos";

import type { IconName } from "../ui/icon";

export {
	activitySummaryLabel,
	compactToolDisplay,
	runningActivityLabel,
	toolLabel,
	toolSkillName,
	workDurationText,
} from "../lib/chat-activity-labels";

const CODE_PREVIEW_LIMIT = 8_000;

/** Hover only: keep the full arguments in the disclosure. */
export function toolCodePreview({ toolName, args }: ToolCallActivity) {
	if (toolName.toLowerCase() !== "codemode" || !isRecord(args)) return null;
	const { code } = args;
	if (typeof code !== "string") return null;
	let end = Math.min(code.length, CODE_PREVIEW_LIMIT);
	if (end < code.length && (code.codePointAt(end - 1) ?? 0) > 0xffff) end--;
	const preview = code.slice(0, end).trimEnd();
	return preview ? (end < code.length ? `${preview}\n…` : preview) : null;
}

/** The icon for a tool call in the desktop UI. */
export function toolIconName(toolName: string, isSkill = false): IconName {
	if (isSkill) return "Puzzle";
	if (toolName.startsWith("mcp__")) return "Plug";
	if (isChatTodoTool(toolName)) return "ListTodo";
	switch (toolName.toLowerCase()) {
		case "codemode":
			return "CodeXml";
		case "list_mcp_resources":
		case "read_mcp_resource":
			return "Plug";
		case "bash":
		case "execute":
			return "Terminal";
		case "read":
			return "BookOpen";
		case "write":
			return "FileText";
		case "edit":
			return "PencilLine";
		case "search":
		case "grep":
		case "find":
		case "tool_search":
			return "Search";
		default:
			return "Wrench";
	}
}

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

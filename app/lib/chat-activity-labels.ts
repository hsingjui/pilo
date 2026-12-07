import type { AssistantActivitySummary } from "@shared/chat/chat-activity-state";
import type {
	AssistantActivity,
	ToolCallActivity,
} from "@shared/chat/chat-activity-types";
import {
	countChatTodos,
	isChatTodoTool,
	parseChatTodos,
} from "@shared/chat/chat-todos";
import {
	fileBasename,
	toolFilePath,
	toolPreview,
} from "@shared/chat/chat-tool-result";
import { formatWorkDuration } from "@shared/format-duration";

import { t } from "../state/i18n";

export function toolLabel(toolName: string): string {
	const mcpTool = /^mcp__(.+?)__(.+)$/.exec(toolName);
	if (mcpTool) return `${mcpTool[1]}/${mcpTool[2]}`;
	if (isChatTodoTool(toolName)) return t("chat.todos");
	switch (toolName.toLowerCase()) {
		case "tool_search":
			return t("chat.findTools");
		case "list_mcp_resources":
			return t("chat.listMcpResources");
		case "read_mcp_resource":
			return t("chat.readMcpResource");
		case "bash":
		case "execute":
			return t("chat.run");
		case "read":
			return t("chat.read");
		case "write":
			return t("chat.write");
		case "edit":
			return t("chat.edit");
		case "search":
		case "grep":
		case "find":
			return t("chat.search");
		default:
			return toolName;
	}
}

export function runningToolLabel(toolName: string, isSkill = false): string {
	if (isSkill) return t("chat.loadingSkill");
	const mcpTool = /^mcp__(.+?)__(.+)$/.exec(toolName);
	if (mcpTool) {
		return t("chat.runningToolAction", {
			tool: `${mcpTool[1]}/${mcpTool[2]}`,
		});
	}
	if (isChatTodoTool(toolName)) return t("chat.updatingTodos");
	switch (toolName.toLowerCase()) {
		case "tool_search":
			return t("chat.findingTools");
		case "list_mcp_resources":
			return t("chat.listingMcpResources");
		case "read_mcp_resource":
			return t("chat.readingMcpResource");
		case "bash":
		case "execute":
			return t("chat.running");
		case "read":
			return t("chat.reading");
		case "write":
			return t("chat.writing");
		case "edit":
			return t("chat.editing");
		case "search":
		case "grep":
		case "find":
			return t("chat.searching");
		default:
			return t("chat.runningToolAction", { tool: toolName });
	}
}

/** A skill a `read` of its `SKILL.md` loads, by its directory's name. */
export function toolSkillName(
	activity: ToolCallActivity,
	filePath: string | null,
): string | null {
	if (activity.toolName.toLowerCase() !== "read" || !filePath) return null;
	return (
		/(?:^|\/)([^/]+)\/SKILL\.md$/.exec(filePath.replace(/\\/g, "/"))?.[1] ??
		null
	);
}

export function workDurationText(durationMs: number): string {
	return formatWorkDuration(durationMs, {
		hour: t("common.hour"),
		minute: t("common.minute"),
		second: t("common.second"),
	});
}

/** What a group still running does now: its last running item. */
export function runningActivityLabel(
	activity: readonly AssistantActivity[],
): string {
	let current: AssistantActivity | undefined;
	for (let index = activity.length - 1; index >= 0; index -= 1) {
		if (activity[index].status === "running") {
			current = activity[index];
			break;
		}
	}
	if (current?.type === "tool") {
		return t("chat.workingTool", { tool: toolLabel(current.toolName) });
	}
	if (current?.type === "thinking") return t("chat.thinking");
	return t("chat.processing");
}

/** What a finished group did, as counts. */
export function activitySummaryLabel(
	summary: AssistantActivitySummary,
): string {
	const parts: string[] = [];
	if (summary.hasThought) parts.push(t("chat.thoughtProcess"));
	if (summary.readFileCount > 0) {
		parts.push(t("chat.readFiles", { count: summary.readFileCount }));
	}
	if (summary.createFileCount > 0) {
		parts.push(t("chat.createdFiles", { count: summary.createFileCount }));
	}
	if (summary.editFileCount > 0) {
		parts.push(t("chat.editedFiles", { count: summary.editFileCount }));
	}
	if (summary.commandCount > 0) {
		parts.push(t("chat.executedCommands", { count: summary.commandCount }));
	}
	return parts.join(" · ") || t("chat.completed");
}

export function compactToolDisplay(activity: ToolCallActivity) {
	const filePath = toolFilePath(activity);
	const skillName = toolSkillName(activity, filePath);
	const todos =
		!activity.isError && isChatTodoTool(activity.toolName)
			? parseChatTodos(activity.args, activity.result)
			: null;
	const label =
		activity.status === "running"
			? runningToolLabel(activity.toolName, skillName !== null)
			: skillName
				? t("chat.skill")
				: toolLabel(activity.toolName);
	const rawPreview = toolPreview(activity);
	const preview = todos
		? t("chat.todoProgress", {
				done: countChatTodos(todos).completed,
				total: todos.length,
			})
		: (skillName ?? (filePath ? fileBasename(filePath) : rawPreview));
	return {
		isSkill: skillName !== null,
		label,
		preview,
		tooltip: filePath ?? rawPreview,
	};
}

import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ToolCallActivity } from "@shared/chat/chat-activity-types";
import { toolEditDiff, toolPreview } from "@shared/chat/chat-tool-result";
import { parseChatTodos } from "@shared/chat/chat-todos";

import { t } from "../../app/state/i18n.ts";
import {
	AssistantMessageRow,
	ToolDetailContent,
	WaitingReplyFooterRow,
} from "../../web/src/chat/ChatConversationView.tsx";
import { UserMessageRow } from "../../web/src/chat/UserMessageRow.tsx";
import { DEFAULT_WORK_PREFERENCES } from "../../web/src/chat/chat-types.ts";
import { WebAppToasts } from "../../web/src/shell/toasts.tsx";
import { Collapsible } from "../../web/src/ui/collapsible.tsx";

test("Collapsible mounts on open and preserves closed state when unmountOnClose is false", () => {
	const closedHtml = renderToStaticMarkup(
		React.createElement(
			Collapsible,
			{ open: false },
			React.createElement("div", null, "hidden-body"),
		),
	);
	assert.equal(closedHtml, "");

	const openHtml = renderToStaticMarkup(
		React.createElement(
			Collapsible,
			{ open: true },
			React.createElement("div", null, "visible-body"),
		),
	);
	assert.match(openHtml, /pilo-collapsible/);
	assert.match(openHtml, /data-state="open"/);
	assert.match(openHtml, /visible-body/);

	const keptClosedHtml = renderToStaticMarkup(
		React.createElement(
			Collapsible,
			{ open: false, unmountOnClose: false },
			React.createElement("div", null, "kept-body"),
		),
	);
	assert.match(keptClosedHtml, /data-state="closed"/);
	assert.match(keptClosedHtml, /aria-hidden="true"/);
	assert.match(keptClosedHtml, /kept-body/);
});

test("ToolDetailContent restores borderless layout, execution summary, write content, diff, images, and todos", () => {
	const bashTool: ToolCallActivity = {
		id: "tool-bash",
		type: "tool",
		toolName: "bash",
		args: { command: "pnpm check" },
		status: "complete",
		result: {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						structuredContent: {
							output: "\nAll checks passed",
							exit_code: 0,
							wall_time_seconds: 1.25,
							truncated: true,
						},
					}),
				},
			],
		},
	};
	const bashHtml = renderToStaticMarkup(
		React.createElement(ToolDetailContent, {
			item: bashTool,
			writeContent: null,
			todos: null,
			diff: null,
			preview: toolPreview(bashTool),
		}),
	);
	assert.match(bashHtml, /All checks passed/);
	assert.match(bashHtml, new RegExp(t("chat.toolExitCode", { code: 0 })));
	assert.match(bashHtml, new RegExp(t("chat.toolOutputTruncated")));
	// No left accent border or boxed code card, and command args are not duplicated.
	assert.doesNotMatch(bashHtml, /border-l-2/);
	assert.doesNotMatch(bashHtml, /border-code-border/);
	assert.doesNotMatch(bashHtml, /"command"/);

	const writeTool: ToolCallActivity = {
		id: "tool-write",
		type: "tool",
		toolName: "write",
		args: { path: "demo.ts", content: "export const ok = true;" },
		status: "complete",
	};
	const writeHtml = renderToStaticMarkup(
		React.createElement(ToolDetailContent, {
			item: writeTool,
			writeContent: "export const ok = true;",
			todos: null,
			diff: null,
			preview: toolPreview(writeTool),
		}),
	);
	assert.match(writeHtml, /export const ok = true;/);
	assert.doesNotMatch(writeHtml, /border-code-border/);

	const editTool: ToolCallActivity = {
		id: "tool-edit",
		type: "tool",
		toolName: "edit",
		args: { path: "demo.ts" },
		status: "complete",
		result: { details: { diff: "-old\n+new" } },
	};
	const editHtml = renderToStaticMarkup(
		React.createElement(ToolDetailContent, {
			item: editTool,
			writeContent: null,
			todos: null,
			diff: toolEditDiff(editTool.result),
			preview: toolPreview(editTool),
		}),
	);
	assert.match(editHtml, /bg-code-added/);
	assert.match(editHtml, /bg-destructive/);
	assert.doesNotMatch(editHtml, /border-code-border/);

	const imageTool: ToolCallActivity = {
		id: "tool-img",
		type: "tool",
		toolName: "read",
		args: { path: "shot.png" },
		status: "complete",
		result: {
			content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
		},
	};
	const imgHtml = renderToStaticMarkup(
		React.createElement(ToolDetailContent, {
			item: imageTool,
			writeContent: null,
			todos: null,
			diff: null,
			preview: toolPreview(imageTool),
		}),
	);
	assert.match(imgHtml, /data:image\/png;base64,iVBORw0KGgo=/);

	const todoTool: ToolCallActivity = {
		id: "tool-todo",
		type: "tool",
		toolName: "todo_write",
		args: {
			todos: [
				{
					id: "1",
					content: "Ship animations",
					status: "in_progress",
					priority: "high",
				},
				{ id: "2", content: "Done item", status: "completed" },
			],
		},
		status: "complete",
	};
	const todos = parseChatTodos(todoTool.args, todoTool.result);
	const todoHtml = renderToStaticMarkup(
		React.createElement(ToolDetailContent, {
			item: todoTool,
			writeContent: null,
			todos,
			diff: null,
			preview: null,
		}),
	);
	assert.match(todoHtml, /Ship animations/);
	assert.match(todoHtml, /line-through/);
	assert.match(todoHtml, /text-status-danger/);
});

test("WebAppToasts marks dismissed toast as closing before removing it", async () => {
	const toasts = new WebAppToasts();
	const id = toasts.show({ title: "Copied", timeout: 0 });
	assert.ok(id);
	assert.equal(toasts.items().length, 1);
	assert.equal(toasts.items()[0]?.closing, undefined);

	toasts.dismiss(id);
	assert.equal(toasts.items().length, 1);
	assert.equal(toasts.items()[0]?.closing, true);

	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(toasts.items().length, 0);
	toasts.dispose();
});

test("UserMessageRow, AssistantMessageRow, and WaitingReplyFooterRow apply entrance classes only when requested", () => {
	const dummyClient = {} as never;
	const userMessage = {
		id: "u-enter",
		role: "user" as const,
		text: "Animate me",
		time: "10:00",
	};
	const staticUserHtml = renderToStaticMarkup(
		React.createElement(UserMessageRow, {
			message: userMessage,
			isDesktop: false,
			client: dummyClient,
			projectId: null,
			sessionPath: null,
			sessionKey: "s1",
			onPreviewImage: () => {},
		}),
	);
	assert.doesNotMatch(staticUserHtml, /chat-user-message-enter/);

	const enteringUserHtml = renderToStaticMarkup(
		React.createElement(UserMessageRow, {
			message: userMessage,
			entrance: { kind: "user", staggered: false },
			isDesktop: false,
			client: dummyClient,
			projectId: null,
			sessionPath: null,
			sessionKey: "s1",
			onPreviewImage: () => {},
		}),
	);
	assert.match(enteringUserHtml, /chat-user-message-enter/);

	const assistantMessage = {
		id: "a-enter",
		role: "assistant" as const,
		text: "",
		time: "10:00",
		streaming: true,
	};
	const staticAssistantHtml = renderToStaticMarkup(
		React.createElement(AssistantMessageRow, {
			message: assistantMessage,
			isDesktop: false,
			preferences: DEFAULT_WORK_PREFERENCES,
		}),
	);
	assert.doesNotMatch(staticAssistantHtml, /chat-assistant-message-enter/);

	const staggeredAssistantHtml = renderToStaticMarkup(
		React.createElement(AssistantMessageRow, {
			message: assistantMessage,
			entrance: { kind: "assistant", staggered: true },
			isDesktop: false,
			preferences: DEFAULT_WORK_PREFERENCES,
		}),
	);
	assert.match(
		staggeredAssistantHtml,
		/chat-assistant-message-enter-staggered/,
	);

	const waitingHtml = renderToStaticMarkup(
		React.createElement(WaitingReplyFooterRow, {
			preferences: DEFAULT_WORK_PREFERENCES,
		}),
	);
	assert.match(waitingHtml, /chat-assistant-message-enter/);
});

import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { HostClient } from "@shared/api/host-client";
import type { AssistantContentItem } from "@shared/chat/chat-activity-state";
import type { ChatMessage } from "@shared/chat/conversation-types";

import { t } from "../../app/state/i18n.ts";
import type {
	ChatTranscriptState,
	ChatTranscriptStore,
} from "../../app/state/chat-transcript-store.ts";
import {
	AssistantMessageRow,
	ChatConversationView,
	ChatTodoCapsule,
	WaitingReplyFooterRow,
} from "../../web/src/chat/ChatConversationView.tsx";
import {
	ChatDisclosureContext,
	WebChatExpansion,
} from "../../web/src/chat/chat-expansion.ts";
import {
	AgentActivityIndicator,
	CompactActivityGroup,
	CompactWorkHeader,
	splitCompactCompletedContent,
} from "../../web/src/chat/CompactActivity.tsx";
import { runningToolLabel } from "../../web/src/chat/chat-activity-labels.ts";

function fakeTranscriptStore(state: ChatTranscriptState): ChatTranscriptStore {
	return {
		state: () => state,
		loadRange: () => {},
		refresh: () => Promise.resolve(),
	} as unknown as ChatTranscriptStore;
}

const fakeClient = {} as unknown as HostClient;

test("splitCompactCompletedContent folds work before final answer and trailing activity after stop", () => {
	const items: AssistantContentItem[] = [
		{ id: "th-1", type: "thinking", text: "Plan", status: "complete" },
		{
			id: "t-1",
			type: "tool",
			toolName: "read",
			args: { path: "src/a.ts" },
			status: "complete",
		},
		{ id: "txt-1", type: "text", text: "Intermediate note" },
		{
			id: "t-2",
			type: "tool",
			toolName: "edit",
			args: { path: "src/a.ts" },
			status: "complete",
		},
		{ id: "txt-2", type: "text", text: "Final answer." },
		{
			id: "t-3",
			type: "tool",
			toolName: "bash",
			args: { command: "pnpm test" },
			status: "complete",
		},
	];
	const result = splitCompactCompletedContent(items);
	assert.equal(result.hasCollapsedWork, true);
	assert.deepEqual(
		result.final.map((i) => i.id),
		["txt-2"],
	);
	assert.deepEqual(
		result.work.map((i) => i.id),
		["th-1", "t-1", "txt-1", "t-2", "t-3"],
	);

	const onlyWork = splitCompactCompletedContent(items.slice(0, 2));
	assert.equal(onlyWork.hasCollapsedWork, true);
	assert.equal(onlyWork.final.length, 0);
	assert.equal(onlyWork.work.length, 2);
});

test("runningToolLabel maps standard tools, skills, todo tools, and MCP tools", () => {
	assert.equal(runningToolLabel("read"), t("chat.reading"));
	assert.equal(runningToolLabel("read", true), t("chat.loadingSkill"));
	assert.equal(runningToolLabel("edit"), t("chat.editing"));
	assert.equal(runningToolLabel("write"), t("chat.writing"));
	assert.equal(runningToolLabel("bash"), t("chat.running"));
	assert.equal(runningToolLabel("grep"), t("chat.searching"));
	assert.equal(
		runningToolLabel("mcp__github__list_issues"),
		t("chat.runningToolAction", { tool: "github/list_issues" }),
	);
});

test("CompactWorkHeader and CompactActivityGroup render live ticker and completed summary", () => {
	const activities = [
		{
			id: "th-1",
			type: "thinking" as const,
			text: "First line\nInspecting compact mode",
			status: "complete" as const,
		},
		{
			id: "tool-1",
			type: "tool" as const,
			toolName: "read",
			args: { path: "web/src/chat/ChatConversationView.tsx" },
			status: "running" as const,
		},
	];

	const liveHeaderHtml = renderToStaticMarkup(
		React.createElement(CompactWorkHeader, {
			streaming: true,
			workClockStartedAtMs: performance.now() - 5_000,
			activities,
			showWorkDuration: true,
		}),
	);
	assert.match(liveHeaderHtml, /chat-agent-activity-dot-pulse/);
	assert.match(
		liveHeaderHtml,
		new RegExp(t("chat.workingDuration", { duration: "5" }).slice(0, 2)),
	);

	const liveGroupHtml = renderToStaticMarkup(
		React.createElement(CompactActivityGroup, {
			activities,
			live: true,
			followedByText: false,
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
			renderToolIcon: () =>
				React.createElement("span", { "data-icon": "read" }),
			renderItems: () => React.createElement("div", null, "detail-items"),
		}),
	);
	assert.match(liveGroupHtml, /Inspecting compact mode/);
	assert.match(liveGroupHtml, new RegExp(t("chat.reading")));
	assert.match(liveGroupHtml, /ChatConversationView\.tsx/);

	const settledActivities = [
		activities[0],
		{
			id: "tool-1",
			type: "tool" as const,
			toolName: "read",
			args: { path: "web/src/chat/ChatConversationView.tsx" },
			status: "complete" as const,
		},
	];
	const settledGroupHtml = renderToStaticMarkup(
		React.createElement(CompactActivityGroup, {
			activities: settledActivities,
			live: false,
			followedByText: true,
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
			renderToolIcon: () =>
				React.createElement("span", { "data-icon": "read" }),
			renderItems: () => React.createElement("div", null, "detail-items"),
		}),
	);
	assert.match(settledGroupHtml, new RegExp(t("chat.thoughtProcess")));
});

test("ChatConversationView renders not_loaded waiting view and abortUnconfirmed banner, and WaitingReplyFooterRow adapts both modes", () => {
	const notLoadedHtml = renderToStaticMarkup(
		React.createElement(ChatConversationView, {
			chat: fakeTranscriptStore({
				sessionKey: "s-1",
				status: "not_loaded",
				conversation: null,
				historyPrefix: [],
				source: null,
			}),
			client: fakeClient,
			sessionKey: "s-1",
			projectId: "p-1",
			sessionPath: null,
			projectName: "Pilo",
			sessionTitle: null,
		}),
	);
	assert.match(notLoadedHtml, new RegExp(t("chat.waitingResponse")));
	assert.match(notLoadedHtml, new RegExp(t("chat.refreshTranscript")));
	assert.doesNotMatch(notLoadedHtml, new RegExp(t("chat.todayPrompt")));

	const baseMessages: ChatMessage[] = [
		{
			id: "u-1",
			role: "user",
			text: "Hello Pi",
			time: "12:00",
		},
	];
	const abortViewHtml = renderToStaticMarkup(
		React.createElement(ChatConversationView, {
			chat: fakeTranscriptStore({
				sessionKey: "s-1",
				status: "ready",
				conversation: {
					messages: baseMessages,
					active: {
						workClockStartedAtMs: performance.now() - 3_000,
						firstRuntimeUserSeen: true,
					},
					pendingUsers: [],
				},
				historyPrefix: [],
				source: "snapshot",
				waitingForReply: true,
				abortUnconfirmed: true,
			}),
			client: fakeClient,
			sessionKey: "s-1",
			projectId: "p-1",
			sessionPath: null,
			projectName: "Pilo",
			sessionTitle: null,
			workPreferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
		}),
	);
	assert.match(
		abortViewHtml,
		new RegExp(t("chat.modelStreamAbortUnconfirmed")),
	);
	assert.doesNotMatch(abortViewHtml, new RegExp(t("chat.todayPrompt")));

	const standardWaitingHtml = renderToStaticMarkup(
		React.createElement(WaitingReplyFooterRow, {
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: false,
				showWorkDuration: true,
			},
			clockStartedAtMs: performance.now() - 3_000,
		}),
	);
	assert.match(standardWaitingHtml, new RegExp(t("chat.waitingResponse")));
	assert.doesNotMatch(standardWaitingHtml, /bg-border\/60/);

	const compactWaitingHtml = renderToStaticMarkup(
		React.createElement(WaitingReplyFooterRow, {
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
			clockStartedAtMs: performance.now() - 3_000,
		}),
	);
	assert.match(compactWaitingHtml, new RegExp(t("chat.waitingResponse")));
	assert.match(compactWaitingHtml, /bg-border\/60/);
});

test("AssistantMessageRow adapts standard and compact output modes across pending, streaming, and settled turns", () => {
	const pendingAssistant: Extract<ChatMessage, { role: "assistant" }> = {
		id: "a-pending",
		role: "assistant",
		text: "",
		time: "12:00",
		streaming: true,
		pendingStatus: "starting",
		workClockStartedAtMs: performance.now() - 1_000,
	};
	const pendingCompactHtml = renderToStaticMarkup(
		React.createElement(AssistantMessageRow, {
			message: pendingAssistant,
			isDesktop: true,
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
		}),
	);
	// Before any output arrives, compact mode still renders the standalone status indicator.
	assert.match(pendingCompactHtml, new RegExp(t("chat.starting")));
	assert.match(pendingCompactHtml, /chat-agent-activity-label/);

	const streamingAssistant: Extract<ChatMessage, { role: "assistant" }> = {
		id: "a-1",
		role: "assistant",
		text: "",
		time: "12:00",
		streaming: true,
		workClockStartedAtMs: performance.now() - 4_000,
		content: [
			{
				id: "th-1",
				type: "thinking",
				text: "Running checks",
				status: "complete",
			},
			{
				id: "t-1",
				type: "tool",
				toolName: "bash",
				args: { command: "pnpm check" },
				status: "running",
			},
		],
	};

	const standardHtml = renderToStaticMarkup(
		React.createElement(AssistantMessageRow, {
			message: streamingAssistant,
			isDesktop: true,
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: false,
				showWorkDuration: true,
			},
		}),
	);
	// Standard mode keeps the bottom processing indicator and non-compact activity header.
	assert.match(standardHtml, new RegExp(t("chat.processing")));
	assert.match(standardHtml, /chat-agent-activity-label/);

	const compactHtml = renderToStaticMarkup(
		React.createElement(AssistantMessageRow, {
			message: streamingAssistant,
			isDesktop: true,
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
		}),
	);
	// Compact mode hides the standalone bottom status once output appears and renders running tool label.
	assert.match(compactHtml, /Running checks/);
	assert.match(compactHtml, new RegExp(t("chat.running")));
	assert.doesNotMatch(compactHtml, /chat-agent-activity-label/);

	const settledAssistant: Extract<ChatMessage, { role: "assistant" }> = {
		id: "a-2",
		role: "assistant",
		text: "All done.",
		time: "12:01",
		streaming: false,
		workDurationMs: 6_000,
		content: [
			{
				id: "th-1",
				type: "thinking",
				text: "Investigating",
				status: "complete",
			},
			{
				id: "t-1",
				type: "tool",
				toolName: "read",
				args: { path: "app/App.tsx" },
				status: "complete",
			},
			{
				id: "txt-1",
				type: "text",
				text: "All done.",
			},
		],
	};
	const compactSettledHtml = renderToStaticMarkup(
		React.createElement(AssistantMessageRow, {
			message: settledAssistant,
			isDesktop: true,
			preferences: {
				collapseCompletedActivity: true,
				compactOutput: true,
				showWorkDuration: true,
			},
		}),
	);
	assert.match(compactSettledHtml, /All done\./);
	assert.match(compactSettledHtml, /aria-expanded="false"/);

	const indicatorHtml = renderToStaticMarkup(
		React.createElement(AgentActivityIndicator, { label: t("chat.starting") }),
	);
	assert.match(indicatorHtml, new RegExp(t("chat.starting")));
});

test("CompactActivityGroup keeps trigger row count stable when opened during live streaming", () => {
	const expansion = new WebChatExpansion();
	expansion.setOpen("m-1:g-1:group", true);
	const activities = [
		{
			id: "th-1",
			type: "thinking" as const,
			text: "Checking layout stability",
			status: "complete" as const,
		},
		{
			id: "tool-1",
			type: "tool" as const,
			toolName: "read",
			args: { path: "web/src/ui/collapsible.tsx" },
			status: "running" as const,
		},
	];

	const openedHtml = renderToStaticMarkup(
		React.createElement(
			ChatDisclosureContext.Provider,
			{
				value: {
					expansion,
					onDisclosure: () => undefined,
					onDisclosureSettled: () => undefined,
				},
			},
			React.createElement(CompactActivityGroup, {
				messageId: "m-1",
				groupKey: "m-1:g-1",
				activities,
				live: true,
				followedByText: false,
				preferences: {
					collapseCompletedActivity: true,
					compactOutput: true,
					showWorkDuration: true,
				},
				renderToolIcon: () =>
					React.createElement("span", { "data-icon": "read" }),
				renderItems: () => React.createElement("div", null, "detail-items"),
			}),
		),
	);
	assert.match(openedHtml, /Checking layout stability/);
	assert.match(openedHtml, /collapsible\.tsx/);
	assert.match(openedHtml, /detail-items/);
});

test("ChatTodoCapsule renders as a bottom-anchored popover trigger instead of an inline Collapsible", () => {
	const html = renderToStaticMarkup(
		React.createElement(ChatTodoCapsule, {
			sessionKey: "s-1",
			chat: fakeTranscriptStore({
				sessionKey: "s-1",
				status: "ready",
				conversation: {
					messages: [
						{
							id: "a-1",
							role: "assistant",
							text: "",
							time: "12:00",
							streaming: true,
							content: [
								{
									id: "tool-todo",
									type: "tool",
									toolName: "todo_write",
									args: {
										todos: [
											{
												id: "1",
												content: "Refine chat disclosure motion",
												status: "in_progress",
											},
											{
												id: "2",
												content: "Verify popover layout",
												status: "pending",
											},
										],
									},
									status: "complete",
								},
							],
						},
					],
					active: null,
					pendingUsers: [],
				},
				historyPrefix: [],
				source: "snapshot",
			}),
		}),
	);
	assert.match(html, /Refine chat disclosure motion/);
	assert.match(html, /0\/2/);
	assert.match(html, /aria-expanded="false"/);
	assert.doesNotMatch(html, /pilo-collapsible/);
	assert.doesNotMatch(html, /rotate-180/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";

import type { ChatTranscriptStore } from "../../app/state/chat-transcript-store.ts";
import { initializeI18n } from "../../app/state/i18n.ts";
import { ToolCallRow } from "../../web/src/chat/ChatToolActivity.tsx";
import { CompactActivityScroll } from "../../web/src/chat/CompactActivity.tsx";
import {
	ChatDisclosureContext,
	type ChatDisclosureOptions,
	WebChatExpansion,
} from "../../web/src/chat/chat-expansion.ts";
import { useChatConversationScroll } from "../../web/src/chat/use-chat-conversation-scroll.ts";

async function withDom(
	fn: (env: {
		dom: JSDOM;
		container: HTMLElement;
		root: ReturnType<typeof createRoot>;
	}) => Promise<void>,
): Promise<void> {
	const dom = new JSDOM(
		"<!doctype html><html><body><div id='root'></div></body></html>",
		{ url: "https://mac.local/" },
	);
	const prevWindow = globalThis.window;
	const prevDocument = globalThis.document;
	const prevElement = globalThis.Element;
	const prevHTMLElement = globalThis.HTMLElement;
	const prevRAF = globalThis.requestAnimationFrame;
	const prevCAF = globalThis.cancelAnimationFrame;
	const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
		.IS_REACT_ACT_ENVIRONMENT;

	dom.window.matchMedia = (query: string) =>
		({
			matches: query.includes("prefers-reduced-motion"),
			media: query,
			onchange: null,
			addListener: () => undefined,
			removeListener: () => undefined,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
			dispatchEvent: () => false,
		}) as unknown as MediaQueryList;

	const raf = (cb: FrameRequestCallback) =>
		dom.window.setTimeout(() => cb(performance.now()), 0);
	const caf = (id: number) => dom.window.clearTimeout(id);
	dom.window.requestAnimationFrame = raf;
	dom.window.cancelAnimationFrame = caf;

	Object.assign(globalThis, {
		window: dom.window,
		document: dom.window.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		requestAnimationFrame: raf,
		cancelAnimationFrame: caf,
		IS_REACT_ACT_ENVIRONMENT: true,
	});

	initializeI18n("en-US");
	const container = dom.window.document.getElementById("root")!;
	const root = createRoot(container);

	try {
		await fn({ dom, container, root });
	} finally {
		await act(async () => {
			root.unmount();
		});
		Object.assign(globalThis, {
			window: prevWindow,
			document: prevDocument,
			Element: prevElement,
			HTMLElement: prevHTMLElement,
			requestAnimationFrame: prevRAF,
			cancelAnimationFrame: prevCAF,
			IS_REACT_ACT_ENVIRONMENT: prevAct,
		});
		dom.window.close();
	}
}

async function flushFrames(remaining = 6): Promise<void> {
	if (remaining <= 0) return;
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	return flushFrames(remaining - 1);
}

test("CompactActivityScroll forwards collapse without collapsibleEl and forwards onDisclosureSettled", async () => {
	await withDom(async ({ container, root }) => {
		const expansion = new WebChatExpansion();
		const disclosureCalls: Array<{
			expanding: boolean;
			options?: ChatDisclosureOptions;
		}> = [];
		let settledCount = 0;

		const item = {
			id: "tool-1",
			type: "tool" as const,
			toolName: "bash",
			args: { command: "echo hello" },
			result: { content: [{ type: "text", text: "hello" }] },
			status: "complete" as const,
		};

		await act(async () => {
			root.render(
				React.createElement(
					ChatDisclosureContext.Provider,
					{
						value: {
							expansion,
							onDisclosure: (expanding, options) => {
								disclosureCalls.push({ expanding, options });
							},
							onDisclosureSettled: () => {
								settledCount += 1;
							},
						},
					},
					React.createElement(
						CompactActivityScroll,
						null,
						React.createElement(ToolCallRow, {
							messageId: "m-1",
							item,
						}),
					),
				),
			);
		});

		const trigger = container.querySelector("button");
		assert.ok(trigger);

		await act(async () => {
			trigger.click();
		});
		assert.equal(disclosureCalls.length, 1);
		assert.equal(disclosureCalls[0]?.expanding, true);
		assert.equal(disclosureCalls[0]?.options?.anchorEl, trigger);

		await act(async () => {
			trigger.click();
		});
		assert.equal(disclosureCalls.length, 2);
		assert.equal(disclosureCalls[1]?.expanding, false);
		assert.equal(disclosureCalls[1]?.options?.anchorEl, trigger);
		assert.equal(disclosureCalls[1]?.options?.collapsibleEl, undefined);
		assert.equal(settledCount, 1);
	});
});

test("useChatConversationScroll resumes bottom-following after collapsing a tool card inside CompactActivityScroll or with zero measured height", async () => {
	await withDom(async ({ container, root }) => {
		const expansion = new WebChatExpansion();
		const chat = {
			loadRange: () => undefined,
		} as unknown as ChatTranscriptStore;
		const item = {
			id: "tool-1",
			type: "tool" as const,
			toolName: "bash",
			args: { command: "seq 1 20" },
			result: { content: [{ type: "text", text: "line 1\nline 2" }] },
			status: "running" as const,
		};

		let scrollHeightValue = 2000;
		const clientHeightValue = 600;
		let viewportNode: HTMLDivElement | null = null;
		let latestApi: ReturnType<typeof useChatConversationScroll> | null = null;

		function Harness() {
			const scrollRef = useRef<HTMLDivElement | null>(null);
			const api = useChatConversationScroll({
				chat,
				sessionKey: "s-1",
				activeScrollRef: scrollRef,
				visibleMessages: [
					{
						id: "m-1",
						role: "assistant",
						text: "",
						streaming: true,
						content: [item],
					},
				],
				historyPrefix: [],
				hasPlaceholders: false,
				hasMessages: true,
				waitingForReply: false,
				totalListItems: 1,
			});
			latestApi = api;

			return React.createElement(
				"div",
				{
					ref: (node: HTMLDivElement | null) => {
						scrollRef.current = node;
						viewportNode = node;
						if (node) {
							Object.defineProperty(node, "scrollHeight", {
								configurable: true,
								get: () => scrollHeightValue,
							});
							Object.defineProperty(node, "clientHeight", {
								configurable: true,
								get: () => clientHeightValue,
							});
						}
					},
				},
				React.createElement(
					ChatDisclosureContext.Provider,
					{
						value: {
							expansion,
							onDisclosure: api.handleDisclosure,
							onDisclosureSettled: api.handleDisclosureSettled,
						},
					},
					React.createElement(
						CompactActivityScroll,
						null,
						React.createElement(ToolCallRow, {
							messageId: "m-1",
							item,
						}),
					),
				),
			);
		}

		await act(async () => {
			root.render(React.createElement(Harness));
		});
		await flushFrames();

		assert.ok(viewportNode);
		assert.equal(viewportNode.scrollTop, 1400);

		const trigger = container.querySelector("button");
		assert.ok(trigger);

		// Expand tool card inside CompactActivityScroll: auto-follow pauses.
		await act(async () => {
			trigger.click();
		});
		scrollHeightValue = 2400;
		await act(async () => {
			latestApi?.handleVirtualizerResize();
		});
		assert.equal(viewportNode.scrollTop, 1400);
		assert.equal(latestApi?.showScrollToLatest, true);

		// Collapse tool card (omitted collapsibleEl -> collapseHeight === 0):
		// settles via onClosed -> resumes following and catches up to bottom.
		await act(async () => {
			trigger.click();
		});
		await flushFrames();

		assert.equal(viewportNode.scrollTop, 1800);
		assert.equal(latestApi?.showScrollToLatest, false);

		// Subsequent streaming growth keeps auto-following.
		scrollHeightValue = 2600;
		await act(async () => {
			latestApi?.handleVirtualizerResize();
		});
		assert.equal(viewportNode.scrollTop, 2000);
	});
});

import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { t } from "../../app/state/i18n.ts";
import { ShikiCodeBlock } from "../../web/src/chat/MarkdownCodeBlock.tsx";
import { MarkdownRenderer } from "../../web/src/chat/MarkdownRenderer.tsx";
import {
	MarkdownText,
	markdownRendererStatus,
	preloadMarkdownRenderer,
} from "../../web/src/chat/MarkdownText.tsx";
import { MarkdownMediaContext } from "../../web/src/chat/markdown-context.ts";
import {
	getCachedHighlightHtml,
	highlightCodeWithShiki,
} from "../../web/src/chat/shiki-highlighter.ts";
import { writeTextToClipboard } from "../../web/src/ui/copy-button.tsx";

test("ShikiCodeBlock omits language header and renders floating icon-only copy button", () => {
	const html = renderToStaticMarkup(
		React.createElement(ShikiCodeBlock, {
			code: "const answer = 42;",
			language: "typescript",
		}),
	);

	assert.doesNotMatch(html, />typescript</);
	assert.doesNotMatch(html, />text</);
	assert.match(html, /class="[^"]*touch-reveal[^"]*absolute[^"]*"/);
	assert.match(html, new RegExp(`aria-label="${t("chat.copyCode")}"`));
	assert.match(html, new RegExp(`title="${t("chat.copyCode")}"`));
	assert.doesNotMatch(html, new RegExp(`<span>${t("chat.copy")}</span>`));
	assert.match(html, /const answer = 42;/);
});

test("MarkdownRenderer makes ordinary inline code interactive without wrapping links or file links", () => {
	const markdown = [
		"Run `pnpm test` and check [`docs-code`](https://example.com) or `web/src/index.css`.",
		"",
		"```rust",
		'println!("hi");',
		"```",
	].join("\n");

	const html = renderToStaticMarkup(
		React.createElement(
			MarkdownMediaContext.Provider,
			{
				value: {
					projectPath: "/repo",
					onFileLink: () => {},
				},
			},
			React.createElement(MarkdownRenderer, { text: markdown }),
		),
	);

	// Ordinary inline code stays a native <code> with role="button", tabIndex=0, aria-describedby, no title tooltip.
	assert.match(
		html,
		/<code[^>]*role="button"[^>]*tabindex="0"[^>]*aria-describedby="[^"]+"[^>]*>pnpm test<\/code>/,
	);
	assert.doesNotMatch(html, /<code[^>]*title="[^"]*"[^>]*>pnpm test<\/code>/);
	assert.doesNotMatch(html, /<code[^>]*node="\[object Object\]"/);

	// Inline code inside an external link stays non-interactive so link navigation wins.
	const linkCodeMatch = html.match(/<code[^>]*>docs-code<\/code>/);
	assert.ok(linkCodeMatch, "expected inline code inside external link");
	assert.doesNotMatch(linkCodeMatch[0], /role="button"/);
	assert.doesNotMatch(linkCodeMatch[0], /tabindex="0"/);

	// Inline code matching a project file path stays a file-link button.
	assert.match(
		html,
		/data-pilo-file-url="file:\/\/\/repo\/web\/src\/index\.css"/,
	);

	// Code block omits the language header while exposing the floating copy action.
	assert.doesNotMatch(html, />rust</);
	assert.match(html, new RegExp(`aria-label="${t("chat.copyCode")}"`));
});

test("MarkdownRenderer compact mode also makes ordinary inline code click-to-copy", () => {
	const html = renderToStaticMarkup(
		React.createElement(MarkdownRenderer, {
			text: "Inspect `cargo check` output",
			compact: true,
		}),
	);

	assert.match(
		html,
		/<code[^>]*role="button"[^>]*tabindex="0"[^>]*aria-describedby="[^"]+"[^>]*>cargo check<\/code>/,
	);
});

test("writeTextToClipboard writes through navigator.clipboard and rejects empty text", async () => {
	const written: string[] = [];
	const originalNavigator = Object.getOwnPropertyDescriptor(
		globalThis,
		"navigator",
	);
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		value: {
			clipboard: {
				writeText: async (value: string) => {
					written.push(value);
				},
			},
		},
	});
	try {
		assert.equal(await writeTextToClipboard(""), false);
		assert.equal(await writeTextToClipboard("pnpm test"), true);
		assert.deepEqual(written, ["pnpm test"]);
	} finally {
		if (originalNavigator) {
			Object.defineProperty(globalThis, "navigator", originalNavigator);
		} else {
			delete (globalThis as { navigator?: unknown }).navigator;
		}
	}
});

test("preloadMarkdownRenderer enables synchronous MarkdownText rendering without raw fence fallback", async () => {
	await preloadMarkdownRenderer();
	assert.equal(markdownRendererStatus(), "ready");

	const html = renderToStaticMarkup(
		React.createElement(MarkdownText, {
			text: "Use `pnpm test`:\n\n```ts\nconst ok = true;\n```",
		}),
	);

	assert.doesNotMatch(html, /```/);
	assert.match(html, /<pre[^>]*><code>const ok = true;<\/code><\/pre>/);
	assert.match(
		html,
		/<code[^>]*role="button"[^>]*tabindex="0"[^>]*>pnpm test<\/code>/,
	);
});

test("highlightCodeWithShiki populates synchronous cache for immediate remount rendering", async () => {
	const code = "const cachedValue: number = 7;";
	assert.equal(getCachedHighlightHtml(code, "ts", false), null);
	const result = await highlightCodeWithShiki(code, "ts", false);
	assert.ok(result?.html.includes("shiki"));
	assert.equal(getCachedHighlightHtml(code, "ts", false), result?.html);
	assert.equal(getCachedHighlightHtml(code, "typescript", false), result?.html);
});

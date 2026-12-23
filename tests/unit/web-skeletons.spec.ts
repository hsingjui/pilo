import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
	ChatHistorySkeleton,
	EmptyHeroSkeleton,
} from "../../web/src/chat/ChatSkeletons.tsx";
import {
	ModelListSkeleton,
	WorkspaceComposerSkeleton,
} from "../../web/src/composer/ComposerSkeleton.tsx";
import {
	SidebarArchiveSkeleton,
	SidebarSessionRowsSkeleton,
	WorkspaceSidebarSkeleton,
} from "../../web/src/sidebar/SidebarSkeleton.tsx";
import { Skeleton } from "../../web/src/ui/skeleton.tsx";
import { WorkspaceSkeleton } from "../../web/src/workspace/WorkspaceSkeleton.tsx";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

test("web/src/index.css maps skeleton line theme tokens and keeps hero entrance in place", () => {
	const css = fs.readFileSync(path.join(repoRoot, "web/src/index.css"), "utf8");
	assert.match(css, /--color-skeleton-line:\s*hsl\(var\(--skeleton-line\)\);/);
	assert.match(
		css,
		/--color-skeleton-line-strong:\s*hsl\(var\(--skeleton-line-strong\)\);/,
	);
	assert.match(css, /@layer components\s*\{[\s\S]*?\.pilo-skeleton-bone\b/);
	const heroKeyframes = css.match(
		/@keyframes pilo-hero-enter\s*\{[\s\S]*?\n\}/,
	);
	assert.ok(heroKeyframes, "expected @keyframes pilo-hero-enter");
	assert.doesNotMatch(heroKeyframes[0], /translateY/);
});

test("Skeleton primitive supports strong emphasis and inline button-safe rendering", () => {
	const baseHtml = renderToStaticMarkup(
		React.createElement(Skeleton, { className: "h-3 w-20" }),
	);
	assert.match(baseHtml, /^<div\b/);
	assert.match(baseHtml, /aria-hidden="true"/);
	assert.match(baseHtml, /\bpilo-skeleton-bone\b/);
	assert.match(baseHtml, /\bbg-skeleton-line\b/);
	assert.match(baseHtml, /\brounded-md\b/);

	const strongInlineHtml = renderToStaticMarkup(
		React.createElement(Skeleton, {
			strong: true,
			inline: true,
			className: "h-2.5 w-8 rounded-full",
		}),
	);
	assert.match(strongInlineHtml, /^<span\b/);
	assert.match(strongInlineHtml, /\binline-block\b/);
	assert.match(strongInlineHtml, /\bbg-skeleton-line-strong\b/);
	assert.match(strongInlineHtml, /\brounded-full\b/);
	assert.doesNotMatch(strongInlineHtml, /\brounded-md\b/);
});

test("WorkspaceSkeleton mirrors desktop and mobile layouts 1:1", () => {
	const desktopHtml = renderToStaticMarkup(
		React.createElement(WorkspaceSkeleton, {
			isDesktop: true,
			label: "Loading…",
			titlePlaceholder: "今天要做点什么？",
		}),
	);
	assert.match(desktopHtml, /data-testid="workspace-loading-skeleton"/);
	assert.match(desktopHtml, /role="status"/);
	assert.match(desktopHtml, /aria-busy="true"/);
	assert.match(desktopHtml, /data-testid="sidebar-loading"/);
	assert.match(desktopHtml, /data-testid="empty-hero-loading"/);
	assert.match(desktopHtml, /data-testid="composer-loading-skeleton"/);
	assert.match(desktopHtml, /pilo-sidebar-surface/);
	assert.match(desktopHtml, /pilo-composer-surface/);
	assert.match(desktopHtml, /\bchat-scrollbar\b/);
	assert.match(desktopHtml, /\bmin-h-full\b/);

	const mobileHtml = renderToStaticMarkup(
		React.createElement(WorkspaceSkeleton, {
			isDesktop: false,
			label: "Loading…",
		}),
	);
	assert.doesNotMatch(mobileHtml, /data-testid="sidebar-loading"/);
	assert.match(mobileHtml, /data-testid="empty-hero-loading"/);
	assert.match(mobileHtml, /data-testid="composer-loading-skeleton"/);
});

test("ChatHistorySkeleton renders bottom-anchored multi-turn placeholders matching message geometry", () => {
	const desktopHtml = renderToStaticMarkup(
		React.createElement(ChatHistorySkeleton, {
			isDesktop: true,
			label: "Loading history…",
		}),
	);
	assert.match(desktopHtml, /data-testid="chat-history-loading"/);
	assert.match(desktopHtml, /justify-end/);
	assert.match(desktopHtml, /rounded-bubble/);
	assert.match(desktopHtml, /Loading history…/);
	assert.match(desktopHtml, /class="h-6"/);
	const bubbleMatches = desktopHtml.match(/rounded-bubble/g) ?? [];
	assert.equal(bubbleMatches.length, 6);

	const mobileHtml = renderToStaticMarkup(
		React.createElement(ChatHistorySkeleton, { isDesktop: false }),
	);
	assert.match(mobileHtml, /class="mt-0\.5 h-11"/);
});

test("component-scoped skeletons match desktop and touch row heights", () => {
	const sidebarHtml = renderToStaticMarkup(
		React.createElement(WorkspaceSidebarSkeleton),
	);
	assert.match(sidebarHtml, /w-\[292px\]/);

	const sessionDesktopHtml = renderToStaticMarkup(
		React.createElement(SidebarSessionRowsSkeleton, {
			isDesktop: true,
			label: "Loading…",
		}),
	);
	assert.match(sessionDesktopHtml, /data-testid="sidebar-sessions-loading"/);
	assert.match(sessionDesktopHtml, /\bmin-h-8\b/);

	const sessionMobileHtml = renderToStaticMarkup(
		React.createElement(SidebarSessionRowsSkeleton, { isDesktop: false }),
	);
	assert.match(sessionMobileHtml, /\bmin-h-11\b/);

	const archiveHtml = renderToStaticMarkup(
		React.createElement(SidebarArchiveSkeleton, {
			isDesktop: false,
			showProjectHeader: true,
			label: "Refreshing…",
		}),
	);
	assert.match(archiveHtml, /data-testid="sidebar-archive-loading"/);
	assert.match(archiveHtml, /bg-skeleton-line-strong/);

	const modelTouchHtml = renderToStaticMarkup(
		React.createElement(ModelListSkeleton, {
			touchLayout: true,
			label: "Reading models…",
		}),
	);
	assert.match(modelTouchHtml, /data-testid="model-list-loading"/);
	assert.match(modelTouchHtml, /\bmin-h-12\b/);

	const modelDesktopHtml = renderToStaticMarkup(
		React.createElement(ModelListSkeleton, { touchLayout: false }),
	);
	assert.match(modelDesktopHtml, /\bmin-h-10\b/);

	const heroHtml = renderToStaticMarkup(React.createElement(EmptyHeroSkeleton));
	assert.match(heroHtml, /text-skeleton-line-strong/);

	const composerHtml = renderToStaticMarkup(
		React.createElement(WorkspaceComposerSkeleton, {
			showModel: true,
			scrollbarGutterWidth: 10,
		}),
	);
	assert.match(composerHtml, /pilo-composer-layout/);
	assert.match(composerHtml, /\bmin-h-12\b/);
	assert.match(composerHtml, /["\s]-mt-4["\s]/);
	assert.match(composerHtml, /padding-right:10px/);
	assert.doesNotMatch(
		composerHtml,
		/data-testid="composer-loading-skeleton"[^>]*bg-background/,
	);
});

test("entry boot uses nsh-aligned WorkspaceSkeleton directly, keeps composer height aligned, and stays decoupled from heavy modules", () => {
	const mainSource = fs.readFileSync(
		path.join(repoRoot, "web/src/main.tsx"),
		"utf8",
	);
	assert.match(mainSource, /readRemoteDeviceTokenSync/);
	assert.match(mainSource, /WorkspaceSkeleton/);
	assert.doesNotMatch(mainSource, /AppBootSplash/);

	const composerSource = fs.readFileSync(
		path.join(repoRoot, "web/src/composer/WorkspaceComposer.tsx"),
		"utf8",
	);
	const composerInput = composerSource
		.match(/<textarea\b[\s\S]*?\/>/g)
		?.find((textarea) => textarea.includes("data-chat-composer-input"));
	assert.ok(composerInput, "expected the editable composer textarea");
	assert.match(
		composerInput,
		/\bclassName\s*=\s*\{?\s*["'`](?:[^"'`]*\s)?min-h-12(?=[\s"'`])/,
	);

	const skeletonFiles = [
		"web/src/workspace/WorkspaceSkeleton.tsx",
		"web/src/sidebar/SidebarSkeleton.tsx",
		"web/src/chat/ChatSkeletons.tsx",
		"web/src/composer/ComposerSkeleton.tsx",
		"web/src/workspace/layout-classes.ts",
	];
	for (const relPath of skeletonFiles) {
		const source = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
		const specifiers = Array.from(
			source.matchAll(/^\s*import\b[\s\S]*?\bfrom\s+["']([^"']+)["']/gm),
			(match) => match[1],
		);
		for (const specifier of specifiers) {
			assert.doesNotMatch(
				specifier,
				/(?:RemoteWorkspace|ChatConversationView|WorkspaceSidebar|WorkspaceComposer|streamdown|shiki|mermaid|virtua|@radix-ui)/,
				`${relPath} must not statically import heavy workspace dependency ${specifier}`,
			);
		}
	}
});

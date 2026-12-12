import assert from "node:assert/strict";
import test from "node:test";

import {
	ChatExpansion,
	chatToolExpansionKey,
} from "../../app/lib/chat-expansion.ts";
import { createChatDisclosureFollow } from "../../shared/chat/chat-disclosure-follow.ts";

test("expanding a disclosure at the bottom pauses following and collapsing it after streaming resumes with catch-up", () => {
	const follow = createChatDisclosureFollow();
	follow.onScroll({ offsetY: 1400, maxOffset: 1400, isAtEnd: true });

	// Expanding while following pauses bottom-following.
	follow.onExpand(true, true, "tool:m1:t1");
	assert.equal(follow.isPaused(), true);

	// Stale scroll event at the old bottom right before layout grows keeps it paused.
	let scroll = follow.onScroll({
		offsetY: 1400,
		maxOffset: 1400,
		isAtEnd: true,
	});
	assert.equal(scroll.followPaused, true);

	// Streaming adds content below while offsetY stays stationary.
	scroll = follow.onScroll({ offsetY: 1400, maxOffset: 2200, isAtEnd: false });
	assert.equal(scroll.followPaused, true);
	assert.equal(scroll.cancelPendingResume, false);

	// Collapsing the disclosure resumes following and catches up to the end.
	const collapsed = follow.onCollapse("tool:m1:t1");
	assert.equal(collapsed.followPaused, false);
	assert.equal(collapsed.shouldCatchUpToEnd, true);
});

test("expanding and collapsing without intermediate scroll events still resumes following", () => {
	const follow = createChatDisclosureFollow();
	follow.onExpand(true, true, "tool:m1:t1");
	assert.equal(follow.isPaused(), true);

	const collapsed = follow.onCollapse("tool:m1:t1");
	assert.equal(collapsed.followPaused, false);
	assert.equal(collapsed.shouldCatchUpToEnd, true);
});

test("multiple open disclosures keep following paused until all of them are collapsed", () => {
	const follow = createChatDisclosureFollow();
	follow.onExpand(true, true, "tool:m1:t1");
	follow.onExpand(false, false, "tool:m1:t2");

	let collapsed = follow.onCollapse("tool:m1:t1");
	assert.equal(collapsed.followPaused, true);
	assert.equal(collapsed.shouldCatchUpToEnd, false);

	collapsed = follow.onCollapse("tool:m1:t2");
	assert.equal(collapsed.followPaused, false);
	assert.equal(collapsed.shouldCatchUpToEnd, true);
});

test("collapsing a parent group prunes closed child ChatExpansion keys and resumes following", () => {
	const expansion = new ChatExpansion();
	const follow = createChatDisclosureFollow();
	const toolKey = chatToolExpansionKey("m1", "t1");
	const groupKey = "m1:g1:group";

	expansion.setOpen(toolKey, true);
	follow.onExpand(true, true, toolKey);
	assert.equal(follow.isPaused(), true);

	// Parent group collapses itself and closes child details in ChatExpansion.
	expansion.setOpen(groupKey, false);
	expansion.collapseActivityDetails("m1", [
		{
			id: "t1",
			type: "tool",
			toolName: "bash",
			status: "complete",
		},
	]);

	const collapsed = follow.onCollapse(groupKey, (key) =>
		expansion.isChosenOpen(key),
	);
	assert.equal(collapsed.followPaused, false);
	assert.equal(collapsed.shouldCatchUpToEnd, true);
});

test("collapsing an initially-open group while following never pauses following", () => {
	const follow = createChatDisclosureFollow();
	follow.onScroll({ offsetY: 1400, maxOffset: 1400, isAtEnd: true });

	const collapsed = follow.onCollapse("m1:g1:group");
	assert.equal(collapsed.followPaused, false);
	assert.equal(collapsed.shouldCatchUpToEnd, false);
});

test("scrolling up into history while a disclosure is open cancels catch-up on collapse", () => {
	const follow = createChatDisclosureFollow();
	follow.onScroll({ offsetY: 1400, maxOffset: 1400, isAtEnd: true });
	follow.onExpand(true, true, "tool:m1:t1");

	const scroll = follow.onScroll({
		offsetY: 900,
		maxOffset: 1800,
		isAtEnd: false,
	});
	assert.equal(scroll.cancelPendingResume, true);
	assert.equal(scroll.followPaused, true);

	const collapsed = follow.onCollapse("tool:m1:t1");
	assert.equal(collapsed.followPaused, false);
	assert.equal(collapsed.shouldCatchUpToEnd, false);
});

test("manually scrolling down to the new bottom clears disclosure pause, while stale scroll in a short list does not", () => {
	const shortList = createChatDisclosureFollow();
	shortList.onScroll({ offsetY: 0, maxOffset: 0, isAtEnd: true });
	shortList.onExpand(true, true, "tool:m1:t1");
	assert.equal(
		shortList.onScroll({ offsetY: 0, maxOffset: 0, isAtEnd: true })
			.followPaused,
		true,
	);

	const longList = createChatDisclosureFollow();
	longList.onScroll({ offsetY: 1400, maxOffset: 1400, isAtEnd: true });
	longList.onExpand(true, true, "tool:m1:t1");
	longList.onScroll({ offsetY: 1400, maxOffset: 1800, isAtEnd: false });
	const reached = longList.onScroll({
		offsetY: 1795,
		maxOffset: 1800,
		isAtEnd: true,
	});
	assert.equal(reached.followPaused, false);
});

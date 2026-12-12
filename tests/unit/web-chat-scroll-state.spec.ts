import assert from "node:assert/strict";
import test from "node:test";

import { createChatScrollState } from "../../web/src/chat/chat-scroll-state.ts";

function metrics(scrollTop: number, scrollHeight = 2000, clientHeight = 600) {
	return { scrollTop, scrollHeight, clientHeight };
}

test("scrolling down from history hides scroll-to-latest once under 12px without flashing on virtual remeasure", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);

	// User scrolls up to read earlier messages.
	state.onTouchStart(1400);
	let snap = state.onScroll(metrics(1100));
	assert.equal(snap.following, false);
	assert.equal(snap.showScrollToLatest, true);
	state.onTouchEnd(metrics(1100));
	state.onScrollEnd(metrics(1100));

	// User swipes down toward the bottom; button stays visible until < 12px.
	state.onTouchStart(1100);
	snap = state.onScroll(metrics(1330)); // 70px away (previously triggered < 80px jump)
	assert.equal(snap.following, false);
	assert.equal(snap.showScrollToLatest, true);

	snap = state.onScroll(metrics(1380)); // 20px away
	assert.equal(snap.following, false);
	assert.equal(snap.showScrollToLatest, true);

	snap = state.onScroll(metrics(1392)); // 8px away (< 12px)
	assert.equal(snap.following, true);
	assert.equal(snap.showScrollToLatest, false);

	// Virtualizer measures a taller last item while momentum still moves downward.
	snap = state.onScroll(metrics(1400, 2060, 600)); // 60px away now, still scrolling down
	assert.equal(snap.showScrollToLatest, false);

	// Momentum reaches the new end cleanly.
	state.onTouchEnd(metrics(1455, 2060, 600));
	snap = state.onScroll(metrics(1460, 2060, 600));
	assert.equal(snap.following, true);
	assert.equal(snap.showScrollToLatest, false);

	snap = state.onScrollEnd(metrics(1460, 2060, 600));
	assert.equal(snap.following, true);
	assert.equal(snap.showScrollToLatest, false);
});

test("stopping away from bottom after downward virtual growth reveals button on scrollEnd", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);

	state.onTouchStart(1400);
	state.onScroll(metrics(1200));
	state.onScroll(metrics(1395)); // hides button
	// Height grows and momentum stops short at 45px from bottom.
	let snap = state.onScroll(metrics(1405, 2050, 600));
	assert.equal(snap.showScrollToLatest, false);
	state.onTouchEnd(metrics(1405, 2050, 600));

	snap = state.onScrollEnd(metrics(1405, 2050, 600));
	assert.equal(snap.following, false);
	assert.equal(snap.showScrollToLatest, true);
});

test("hysteresis prevents button flicker on small sub-24px jitter near the bottom", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);

	// Slight upward bounce of 15px stays below the 24px show threshold.
	let snap = state.onScroll(metrics(1385));
	assert.equal(snap.showScrollToLatest, false);

	// Crossing 24px shows the button.
	snap = state.onScroll(metrics(1375));
	assert.equal(snap.showScrollToLatest, true);
	assert.equal(snap.following, false);

	// Moving back to 16px from bottom keeps button visible (above 12px hide threshold).
	snap = state.onScroll(metrics(1384));
	assert.equal(snap.showScrollToLatest, true);
	assert.equal(snap.following, false);

	// Moving within 12px hides it cleanly.
	snap = state.onScroll(metrics(1390));
	assert.equal(snap.showScrollToLatest, false);
	assert.equal(snap.following, true);
});

test("programmatic scrollToBottom keeps button hidden across async virtual measurement frames", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);
	state.onScroll(metrics(600));
	assert.equal(state.snapshot().showScrollToLatest, true);

	let snap = state.startProgrammaticScrollToEnd();
	assert.equal(snap.following, true);
	assert.equal(snap.showScrollToLatest, false);

	// Intermediate scroll frame before virtualizer finishes measuring the tail.
	snap = state.onScroll(metrics(1320, 2000, 600));
	assert.equal(snap.showScrollToLatest, false);

	// Reaches bottom and settles.
	snap = state.onScroll(metrics(1400, 2000, 600));
	assert.equal(snap.following, true);
	assert.equal(snap.showScrollToLatest, false);
});

test("touch interaction blocks auto-follow during streaming and resize", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);

	state.onTouchStart(1400);
	assert.equal(state.canAutoFollow(), false);

	// Streaming expands content while user holds finger on screen.
	let resize = state.onResize(metrics(1400, 2120, 600));
	assert.equal(resize.shouldPinToEnd, false);

	// User drags slightly upward and releases.
	state.onScroll(metrics(1385, 2120, 600));
	state.onTouchEnd(metrics(1385, 2120, 600));
	assert.equal(state.canAutoFollow(), false);
});

test("viewport shrink while following pins to end without showing button, and leaves history untouched", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);

	// Soft keyboard shrinks clientHeight from 600 to 340 while pinned at bottom.
	let resize = state.onResize(metrics(1400, 2000, 340));
	assert.equal(resize.shouldPinToEnd, true);
	assert.equal(resize.showScrollToLatest, false);

	// User scrolls up to history, then keyboard shrinks viewport again.
	state.onWheel(-120, metrics(1000, 2000, 600));
	state.onScroll(metrics(900, 2000, 600));
	resize = state.onResize(metrics(900, 2000, 340));
	assert.equal(resize.shouldPinToEnd, false);
	assert.equal(resize.showScrollToLatest, true);
});

test("disclosure collapse settles cleanly without redundant catch-up or pulling away from history", () => {
	// Case 1: Already pinned at bottom after collapse settles -> no smooth jump.
	const settledAtEnd = createChatScrollState(true);
	settledAtEnd.syncScrollTop(1400);
	settledAtEnd.pauseForDisclosure(metrics(1400, 2000, 600));
	assert.equal(settledAtEnd.snapshot().following, false);

	let resume = settledAtEnd.resumeAfterDisclosureCollapse(
		metrics(1400, 2000, 600),
	);
	assert.equal(resume.following, true);
	assert.equal(resume.shouldCatchUpSmooth, false);

	// Case 2: New content streamed while expanded -> catch up smoothly once closed.
	const needsCatchUp = createChatScrollState(true);
	needsCatchUp.syncScrollTop(1400);
	needsCatchUp.pauseForDisclosure(metrics(1400, 2000, 600));
	resume = needsCatchUp.resumeAfterDisclosureCollapse(metrics(1400, 2300, 600));
	assert.equal(resume.following, true);
	assert.equal(resume.shouldCatchUpSmooth, true);

	// Case 3: User scrolled up while inspecting disclosure -> collapse stays in history.
	const readHistory = createChatScrollState(true);
	readHistory.syncScrollTop(1400);
	readHistory.pauseForDisclosure(metrics(1400, 2000, 600));
	readHistory.onWheel(-120, metrics(1200, 2000, 600));
	readHistory.onScroll(metrics(1100, 2000, 600));
	resume = readHistory.resumeAfterDisclosureCollapse(metrics(1100, 2000, 600));
	assert.equal(resume.following, false);
	assert.equal(resume.shouldCatchUpSmooth, false);

	// Case 4: User scrolled up slightly to reach a card header, then smooth collapse lands at the real bottom -> resumes following cleanly.
	const settledBackToBottom = createChatScrollState(true);
	settledBackToBottom.syncScrollTop(1400);
	settledBackToBottom.pauseForDisclosure(metrics(1400, 2000, 600));
	settledBackToBottom.onWheel(-120, metrics(1250, 2000, 600));
	settledBackToBottom.onScroll(metrics(1250, 2000, 600));
	assert.equal(settledBackToBottom.snapshot().showScrollToLatest, true);
	resume = settledBackToBottom.resumeAfterDisclosureCollapse(
		metrics(1100, 1700, 600),
	);
	assert.equal(resume.following, true);
	assert.equal(resume.showScrollToLatest, false);
	assert.equal(resume.shouldCatchUpSmooth, false);
});

test("opening a history session keeps pinning when soft keyboard shrinks viewport without prior scroll", () => {
	const state = createChatScrollState(true);
	// Opening a short history session leaves programmaticScrollToEnd=true because no scroll event fired.
	state.resetForSession(true);

	// Soft keyboard shrinks viewport from 600 to 340, making the 520px conversation overflow.
	const resize = state.onResize(metrics(0, 520, 340));
	assert.equal(resize.following, true);
	assert.equal(resize.shouldPinToEnd, true);
	assert.equal(resize.showScrollToLatest, false);
});

test("async history growth before initial scrollEnd stays pinned instead of dropping follow", () => {
	const state = createChatScrollState(true);
	state.resetForSession(true);

	// Initial jump reaches old bottom (1400), then lazy Markdown grows scrollHeight to 2080 before scrollEnd.
	const end = state.onScrollEnd(metrics(1400, 2080, 600));
	assert.equal(end.following, true);
	assert.equal(end.showScrollToLatest, false);
	assert.equal(end.shouldPinToEnd, true);

	// Subsequent soft keyboard open still pins cleanly to the new bottom.
	const resize = state.onResize(metrics(1480, 2080, 340));
	assert.equal(resize.following, true);
	assert.equal(resize.shouldPinToEnd, true);
	assert.equal(resize.showScrollToLatest, false);
});

test("smooth scrollToBottom avoids mid-animation resize jumps unless the viewport itself shrinks", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);
	state.onScroll(metrics(600, 2000, 600));
	state.startProgrammaticScrollToEnd(true);

	// Item measurement at unchanged viewport height does not interrupt smooth scroll.
	let resize = state.onResize(metrics(900, 2080, 600));
	assert.equal(resize.shouldPinToEnd, false);

	// Keyboard shrinking clientHeight immediately pins to end and clears smooth mode.
	resize = state.onResize(metrics(900, 2080, 340));
	assert.equal(resize.shouldPinToEnd, true);

	// Subsequent tail item measurement at the shrunk height continues pinning cleanly.
	resize = state.onResize(metrics(1740, 2160, 340));
	assert.equal(resize.shouldPinToEnd, true);
});

test("touching or scrolling up cancels an active keyboard pin window", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);
	state.pinForKeyboard(800);
	assert.equal(state.canAutoFollow(), true);

	// Touching the chat immediately yields control back to the user.
	state.onTouchStart(1400);
	assert.equal(state.canAutoFollow(), false);
	state.onScroll(metrics(1200, 2000, 600));
	state.onTouchEnd(metrics(1200, 2000, 600));
	assert.equal(state.canAutoFollow(), false);

	// Wheel-scrolling up also cancels an active keyboard pin window.
	state.startProgrammaticScrollToEnd(false);
	state.onScroll(metrics(1400, 2000, 600));
	state.pinForKeyboard(800);
	assert.equal(state.canAutoFollow(), true);

	state.onWheel(-120, metrics(1300, 2000, 600));
	assert.equal(state.canAutoFollow(), false);
});

test("returning to foreground pins to end when following and content grew while hidden", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);

	// Hide while pinned at bottom; new messages grow scrollHeight while hidden.
	let vis = state.onVisibilityChange(true, metrics(1400, 2000, 600));
	assert.equal(vis.shouldPinToEnd, false);
	assert.equal(state.canAutoFollow(), false);

	vis = state.onVisibilityChange(false, metrics(1400, 2400, 600));
	assert.equal(vis.following, true);
	assert.equal(vis.showScrollToLatest, false);
	assert.equal(vis.shouldPinToEnd, true);

	// If user had scrolled up to read history before hiding, keep their position.
	state.onWheel(-120, metrics(1000, 2400, 600));
	state.onScroll(metrics(900, 2400, 600));
	state.onVisibilityChange(true, metrics(900, 2400, 600));
	vis = state.onVisibilityChange(false, metrics(900, 2600, 600));
	assert.equal(vis.following, false);
	assert.equal(vis.showScrollToLatest, true);
	assert.equal(vis.shouldPinToEnd, false);
});

test("disclosure pause ignores late scrollEnd, touchEnd, and inertial downward scroll at old bottom", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1396);

	// User clicks to expand a card while near the bottom (4px above maxOffset 1400).
	let snap = state.pauseForDisclosure(metrics(1396, 2000, 600));
	assert.equal(snap.following, false);

	// Trailing downward inertial tick reaches old maxOffset 1400 before the panel grows.
	snap = state.onScroll(metrics(1400, 2000, 600));
	assert.equal(snap.following, false);

	// Late touchEnd and scrollEnd also see the old bottom before layout expands.
	snap = state.onTouchEnd(metrics(1400, 2000, 600));
	assert.equal(snap.following, false);
	const end = state.onScrollEnd(metrics(1400, 2000, 600));
	assert.equal(end.following, false);
	assert.equal(end.shouldPinToEnd, false);

	// When the expanded card increases scrollHeight, resize must NOT pin to end.
	const resize = state.onResize(metrics(1400, 2800, 600));
	assert.equal(resize.following, false);
	assert.equal(resize.shouldPinToEnd, false);
	assert.equal(resize.showScrollToLatest, true);

	// Manually scrolling down to the new bottom resumes following cleanly.
	snap = state.onScroll(metrics(2195, 2800, 600));
	assert.equal(snap.following, true);
	assert.equal(snap.showScrollToLatest, false);
});

test("reduced-motion disclosure collapse resumes pinning without entering smooth-scroll lock", () => {
	const state = createChatScrollState(true);
	state.syncScrollTop(1400);
	state.pauseForDisclosure(metrics(1400, 2000, 600));

	const resume = state.resumeAfterDisclosureCollapse(
		metrics(1400, 2300, 600),
		false,
	);
	assert.equal(resume.following, true);
	assert.equal(resume.shouldCatchUpSmooth, true);
	assert.equal(state.isSmoothScrollingToEnd(), false);

	// Subsequent streaming resize pins to end instead of deferring for a smooth animation.
	const resize = state.onResize(metrics(1700, 2420, 600));
	assert.equal(resize.shouldPinToEnd, true);
});

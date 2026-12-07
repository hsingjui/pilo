import assert from "node:assert/strict";
import test from "node:test";

import {
	computeCollapseAnchorPlan,
	easeCollapseScroll,
	isRestingOnCollapseSpacer,
	reconcileCollapseSpacer,
	sampleCollapseScrollFrame,
} from "../../web/src/chat/chat-collapse-anchor.ts";

function metrics(scrollTop: number, scrollHeight: number, clientHeight = 600) {
	return { scrollTop, scrollHeight, clientHeight };
}

test("easeCollapseScroll matches emphasized-decelerate cubic-bezier(0.2, 0, 0, 1)", () => {
	assert.equal(easeCollapseScroll(-0.1), 0);
	assert.equal(easeCollapseScroll(0), 0);
	assert.equal(easeCollapseScroll(1), 1);
	assert.equal(easeCollapseScroll(1.5), 1);

	let prev = 0;
	for (let i = 1; i <= 10; i += 1) {
		const value = easeCollapseScroll(i / 10);
		assert.ok(value > prev, `expected monotonic increase at step ${i}`);
		prev = value;
	}
	// cubic-bezier(0.2, 0, 0, 1) accelerates early and settles gently.
	assert.ok(easeCollapseScroll(0.5) > 0.75);
});

test("collapsing in the middle of history neither scrolls nor adds a spacer", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(500, 2000, 600), // maxOffset = 1400, remaining = 900
		currentSpacer: 0,
		collapseHeight: 300,
	});
	assert.equal(plan.shouldAnimateScroll, false);
	assert.equal(plan.startScrollTop, 500);
	assert.equal(plan.targetScrollTop, 500);
	assert.equal(plan.initialSpacer, 0);
});

test("collapsing at the bottom plans a synchronized smooth scroll-back with zero leftover spacer", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600), // maxOffset = 1400, remaining = 0
		currentSpacer: 0,
		collapseHeight: 300,
	});
	assert.equal(plan.shouldAnimateScroll, true);
	assert.equal(plan.startScrollTop, 1400);
	assert.equal(plan.targetScrollTop, 1100);
	assert.equal(plan.projectedRealScrollHeight, 1700);
	assert.equal(plan.initialSpacer, 300);

	const mid = sampleCollapseScrollFrame(plan, 600, 0.5);
	assert.ok(mid.scrollTop < 1400 && mid.scrollTop > 1100);
	// Even if Virtua already committed the full 300px shrink, scrollHeight + spacer holds mid.scrollTop.
	assert.ok(
		plan.projectedRealScrollHeight + mid.spacer >= mid.scrollTop + 600 - 0.5,
	);

	const end = sampleCollapseScrollFrame(plan, 600, 1);
	assert.equal(end.scrollTop, 1100);
	assert.equal(end.spacer, 0);
});

test("collapsing near the bottom smoothly settles without exposing bottom whitespace", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1300, 2000, 600), // maxOffset = 1400, remaining = 100
		currentSpacer: 0,
		collapseHeight: 300,
	});
	assert.equal(plan.shouldAnimateScroll, true);
	assert.equal(plan.targetScrollTop, 1100);
	assert.equal(plan.initialSpacer, 200);

	// At every progress point, viewport bottom stays <= real content height (no blank gap).
	for (const p of [0, 0.25, 0.5, 0.75, 1]) {
		const frame = sampleCollapseScrollFrame(plan, 600, p);
		const eased = easeCollapseScroll(p);
		const realHeightAtFrame = 2000 - 300 * eased;
		assert.ok(
			frame.scrollTop + 600 <= realHeightAtFrame + 0.01,
			`viewport bottom exceeded real content at p=${p}`,
		);
	}

	const end = sampleCollapseScrollFrame(plan, 600, 1);
	assert.equal(end.scrollTop, 1100);
	assert.equal(end.spacer, 0);
});

test("collapsing a tall card in a short conversation smoothly glides to scrollTop 0 without early clamping", () => {
	// Conversation is 400px tall once the 800px summary card collapses (< 600px viewport).
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(450, 1200, 600),
		currentSpacer: 0,
		collapseHeight: 800,
	});
	assert.equal(plan.shouldAnimateScroll, true);
	assert.equal(plan.targetScrollTop, 0);
	assert.equal(plan.projectedRealScrollHeight, 400);
	assert.equal(plan.initialSpacer, 650);

	// Late in the tween, spacer still holds scrollTop > 0 above the 400px real height.
	const late = sampleCollapseScrollFrame(plan, 600, 0.8);
	assert.ok(late.scrollTop > 0);
	assert.ok(
		plan.projectedRealScrollHeight + late.spacer >= late.scrollTop + 600 - 0.5,
	);

	// On completion, scrollTop lands at 0 and spacer clears cleanly to 0.
	const end = sampleCollapseScrollFrame(plan, 600, 1);
	assert.equal(end.scrollTop, 0);
	assert.equal(end.spacer, 0);
});

test("concurrent collapses retarget cleanly from mid-flight scrollTop and remaining height", () => {
	// Card A (300px) started collapsing at bottom -> halfway through, realScrollHeight = 1850,
	// scrollTop = 1250, spacer = 150 (total scrollHeight = 2000).
	// User collapses Card B (200px) while Card A still has 150px remaining -> total remaining = 350px.
	const planB = computeCollapseAnchorPlan({
		metrics: metrics(1250, 2000, 600),
		currentSpacer: 150,
		collapseHeight: 350,
	});
	assert.equal(planB.shouldAnimateScroll, true);
	assert.equal(planB.startScrollTop, 1250);
	assert.equal(planB.projectedRealScrollHeight, 1500);
	assert.equal(planB.targetScrollTop, 900);
	assert.equal(planB.initialSpacer, 350);

	const end = sampleCollapseScrollFrame(planB, 600, 1);
	assert.equal(end.scrollTop, 900);
	assert.equal(end.spacer, 0);
});

test("residual spacer from an interrupted animation shrinks cleanly on upward scroll or expansion", () => {
	// Resting on 300px spacer: realScrollHeight = 1700 (realMaxOffset = 1100), total = 2000, scrollTop = 1400.
	assert.equal(isRestingOnCollapseSpacer(metrics(1400, 2000, 600), 300), true);

	// User scrolls up 150px -> only 150px spacer is still needed below viewport.
	assert.equal(reconcileCollapseSpacer(metrics(1250, 2000, 600), 300), 150);

	// User scrolls past realMaxOffset -> spacer clears completely to 0.
	assert.equal(reconcileCollapseSpacer(metrics(1050, 1850, 600), 150), 0);

	// Re-expanding a 200px disclosure while resting on 300px spacer grows total to 2200 (real = 1900, realMax = 1300).
	assert.equal(reconcileCollapseSpacer(metrics(1400, 2200, 600), 300), 100);

	// Re-expanding another 200px clears remaining spacer to 0.
	assert.equal(reconcileCollapseSpacer(metrics(1400, 2200, 600), 100), 0);
});

test("collapsing a long user message with off-screen top smoothly brings header into view and settles to real bounds", () => {
	// Near bottom: bubble top is 420px above viewport top; projectedRealMaxOffset = 900 (< anchorTarget 964).
	const nearBottom = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600),
		currentSpacer: 0,
		collapseHeight: 500,
		anchorTopInViewport: -420,
		collapseAboveTrigger: true,
	});
	assert.equal(nearBottom.shouldAnimateScroll, true);
	assert.equal(nearBottom.targetScrollTop, 900);
	assert.equal(nearBottom.initialSpacer, 500);
	assert.equal(sampleCollapseScrollFrame(nearBottom, 600, 1).spacer, 0);

	// Middle of history: lots of content below -> smoothly scrolls to anchorTarget 564 with zero spacer.
	const midHistory = computeCollapseAnchorPlan({
		metrics: metrics(1000, 3000, 600),
		currentSpacer: 0,
		collapseHeight: 500,
		anchorTopInViewport: -420,
		collapseAboveTrigger: true,
	});
	assert.equal(midHistory.shouldAnimateScroll, true);
	assert.equal(midHistory.targetScrollTop, 564);
	assert.equal(midHistory.initialSpacer, 0);
});

test("collapsing a long user message whose top is already visible smoothly scrolls back to real bottom", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600),
		currentSpacer: 0,
		collapseHeight: 240,
		anchorTopInViewport: 120,
		collapseAboveTrigger: true,
	});
	assert.equal(plan.shouldAnimateScroll, true);
	assert.equal(plan.targetScrollTop, 1160);
	assert.equal(plan.initialSpacer, 240);
	assert.equal(sampleCollapseScrollFrame(plan, 600, 1).spacer, 0);
});

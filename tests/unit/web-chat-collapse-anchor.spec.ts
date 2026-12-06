import assert from "node:assert/strict";
import test from "node:test";

import {
	computeCollapseAnchorPlan,
	isRestingOnCollapseSpacer,
	reconcileCollapseSpacer,
} from "../../web/src/chat/chat-collapse-anchor.ts";

function metrics(scrollTop: number, scrollHeight: number, clientHeight = 600) {
	return { scrollTop, scrollHeight, clientHeight };
}

test("collapsing in the middle of history adds no spacer when remaining content absorbs the shrink", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(500, 2000, 600), // maxOffset = 1400, remaining = 900
		currentSpacer: 0,
		collapseHeight: 300,
	});
	assert.equal(plan.nextScrollTop, null);
	assert.equal(plan.nextSpacer, 0);
});

test("collapsing at the bottom adds an exact transient spacer so scrollTop is never clamped", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600), // maxOffset = 1400, remaining = 0
		currentSpacer: 0,
		collapseHeight: 300,
	});
	assert.equal(plan.nextScrollTop, null);
	assert.equal(plan.nextSpacer, 300);
});

test("collapsing near the bottom only adds the shortfall beyond remaining scrollable height", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1300, 2000, 600), // maxOffset = 1400, remaining = 100
		currentSpacer: 0,
		collapseHeight: 300,
	});
	assert.equal(plan.nextScrollTop, null);
	assert.equal(plan.nextSpacer, 200);
});

test("consecutive and concurrent collapses preserve enough spacer until settlement trims excess", () => {
	// Collapse A (300px) starts at bottom -> spacer = 300.
	const planA = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600),
		currentSpacer: 0,
		collapseHeight: 300,
		hasInFlightCollapse: false,
	});
	assert.equal(planA.nextSpacer, 300);

	// Mid-flight, A has shrunk 100px (realScrollHeight = 1900, total = 2200) and user collapses B (150px).
	const planB = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2200, 600),
		currentSpacer: 300,
		collapseHeight: 150,
		hasInFlightCollapse: true,
	});
	assert.equal(planB.nextSpacer, 450);

	// Both settle: realScrollHeight = 1550 (realMaxOffset = 950), total = 2000, scrollTop = 1400.
	const settled = reconcileCollapseSpacer(metrics(1400, 2000, 600), 450);
	assert.equal(settled, 450);
});

test("scrolling upward or expanding content silently consumes transient spacer without jumping", () => {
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

test("collapsing a long user message whose top scrolled above viewport brings its header back into view", () => {
	// Bubble top is 420px above viewport top; user tapped Hide near bottom of the bubble.
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600),
		currentSpacer: 0,
		collapseHeight: 500,
		anchorTopInViewport: -420,
		collapseAboveTrigger: true,
	});
	// Desired scrollTop = 1400 + (-420) - 16 = 964.
	assert.equal(plan.nextScrollTop, 964);
	// Projected realMaxOffset = 1400 - 500 = 900 -> needs 64px spacer to hold 964.
	assert.equal(plan.nextSpacer, 64);
});

test("collapsing a long user message whose top is already visible keeps scrollTop unchanged", () => {
	const plan = computeCollapseAnchorPlan({
		metrics: metrics(1400, 2000, 600),
		currentSpacer: 0,
		collapseHeight: 240,
		anchorTopInViewport: 120,
		collapseAboveTrigger: true,
	});
	assert.equal(plan.nextScrollTop, null);
	assert.equal(plan.nextSpacer, 240);
});

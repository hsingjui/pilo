import assert from "node:assert/strict";
import test from "node:test";

import {
	beginDrawerGesture,
	estimateMobileDrawerWidth,
	settleDrawerGesture,
	updateDrawerGesture,
} from "../../web/src/sidebar/drawer-gesture.ts";

test("estimates mobile drawer width consistent with responsive CSS bounds", () => {
	assert.equal(estimateMobileDrawerWidth(390), 320);
	assert.equal(estimateMobileDrawerWidth(360), 296);
	assert.equal(estimateMobileDrawerWidth(280), 240);
});

test("locks horizontally on rightward swipe and opens once drag crosses threshold", () => {
	let session = beginDrawerGesture({
		mode: "open",
		x: 120,
		y: 300,
		timeMs: 0,
		drawerWidth: 320,
	});

	// Tiny jitter below 4px stays undecided.
	let update = updateDrawerGesture(session, { x: 122, y: 301, timeMs: 16 });
	assert.equal(update.lockedHorizontal, false);
	assert.equal(update.session.axis, "undecided");

	// Clear rightward swipe claims immediately (>= 4px) and advances progress.
	update = updateDrawerGesture(update.session, { x: 126, y: 302, timeMs: 24 });
	assert.equal(update.lockedHorizontal, true);
	assert.equal(update.session.axis, "horizontal");
	assert.ok(update.progress > 0 && update.progress < 0.15);

	// Drag past distance threshold opens on release.
	update = updateDrawerGesture(update.session, { x: 200, y: 305, timeMs: 180 });
	session = update.session;
	assert.equal(
		settleDrawerGesture(session, { x: 200, timeMs: 260 }).shouldOpen,
		true,
	);
});

test("vertical scroll locks vertically and does not open the drawer", () => {
	const start = beginDrawerGesture({
		mode: "open",
		x: 40,
		y: 200,
		timeMs: 0,
		drawerWidth: 320,
	});

	const vertical = updateDrawerGesture(start, { x: 52, y: 220, timeMs: 16 });
	assert.equal(vertical.lockedHorizontal, false);
	assert.equal(vertical.session.axis, "vertical");

	// Later horizontal drift stays ignored once locked vertical.
	const drift = updateDrawerGesture(vertical.session, {
		x: 200,
		y: 222,
		timeMs: 60,
	});
	assert.equal(drift.lockedHorizontal, false);
	assert.deepEqual(settleDrawerGesture(drift.session, { x: 200, timeMs: 70 }), {
		shouldOpen: false,
		moved: false,
	});
});

test("quick rightward flick opens even below distance threshold, while reversal flick cancels", () => {
	const start = beginDrawerGesture({
		mode: "open",
		x: 80,
		y: 240,
		timeMs: 0,
		drawerWidth: 320,
	});

	const flick = updateDrawerGesture(start, { x: 112, y: 242, timeMs: 40 });
	assert.equal(flick.lockedHorizontal, true);
	assert.equal(
		settleDrawerGesture(flick.session, { x: 112, timeMs: 48 }).shouldOpen,
		true,
	);

	// Drag out past threshold, then briskly flick back left to cancel.
	const dragged = updateDrawerGesture(start, { x: 190, y: 240, timeMs: 120 });
	const reversed = updateDrawerGesture(dragged.session, {
		x: 165,
		y: 240,
		timeMs: 145,
	});
	assert.equal(
		settleDrawerGesture(reversed.session, { x: 165, timeMs: 150 }).shouldOpen,
		false,
	);
});

test("leftward swipe closes an open drawer and short gentle drag snaps back open", () => {
	const start = beginDrawerGesture({
		mode: "close",
		x: 260,
		y: 200,
		timeMs: 0,
		drawerWidth: 320,
	});

	// Short slow drag snaps back open.
	const gentle = updateDrawerGesture(start, { x: 230, y: 202, timeMs: 220 });
	assert.equal(gentle.lockedHorizontal, true);
	assert.equal(
		settleDrawerGesture(gentle.session, { x: 230, timeMs: 400 }).shouldOpen,
		true,
	);

	// Crossing distance threshold closes.
	const far = updateDrawerGesture(gentle.session, {
		x: 180,
		y: 204,
		timeMs: 460,
	});
	assert.equal(
		settleDrawerGesture(far.session, { x: 180, timeMs: 600 }).shouldOpen,
		false,
	);

	// Fast leftward flick closes even at shorter distance.
	const fastClose = updateDrawerGesture(start, { x: 226, y: 200, timeMs: 40 });
	assert.equal(
		settleDrawerGesture(fastClose.session, { x: 226, timeMs: 48 }).shouldOpen,
		false,
	);
});

test("accepts natural slightly diagonal thumb swipes without locking vertically", () => {
	const start = beginDrawerGesture({
		mode: "open",
		x: 150,
		y: 420,
		timeMs: 0,
		drawerWidth: 320,
	});

	// ~37 degree thumb arc (dx=16, dy=12) should lock horizontally and open cleanly.
	const diagonal = updateDrawerGesture(start, { x: 166, y: 432, timeMs: 20 });
	assert.equal(diagonal.lockedHorizontal, true);
	assert.equal(diagonal.session.axis, "horizontal");
});

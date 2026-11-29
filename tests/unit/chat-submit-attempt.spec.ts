import assert from "node:assert/strict";
import test from "node:test";

import { ChatSubmitAttempt } from "../../shared/chat/chat-submit-attempt.ts";

test("a submission stopped before dispatch is cancelled and never dispatches", () => {
	const attempt = new ChatSubmitAttempt();
	assert.equal(attempt.phase, "pending");
	assert.equal(attempt.stopped, false);
	assert.equal(attempt.dispatched, false);

	assert.equal(attempt.stop(), false);
	assert.equal(attempt.phase, "cancelled");
	assert.equal(attempt.stopped, true);
	assert.equal(attempt.dispatch(), false);
	assert.equal(attempt.phase, "cancelled");
	assert.equal(attempt.dispatched, false);
});

test("a submission stopped after dispatch must abort Pi", () => {
	const attempt = new ChatSubmitAttempt();
	assert.equal(attempt.dispatch(), true);
	assert.equal(attempt.dispatch(), true);
	assert.equal(attempt.phase, "dispatched");
	assert.equal(attempt.stopped, false);

	assert.equal(attempt.stop(), true);
	assert.equal(attempt.phase, "aborted");
	assert.equal(attempt.stopped, true);
	assert.equal(attempt.dispatched, true);
	assert.equal(attempt.dispatch(), false);
	assert.equal(attempt.stop(), true);
	assert.equal(attempt.phase, "aborted");
});

import assert from "node:assert/strict";
import test from "node:test";

import {
	CHAT_TOP_FADE_DISTANCE_PX,
	getChatTopFadeOpacity,
} from "../../shared/chat/chat-scroll-to-latest.ts";

test("getChatTopFadeOpacity clamps scrollTop across [0, CHAT_TOP_FADE_DISTANCE_PX]", () => {
	assert.equal(getChatTopFadeOpacity(-10), 0);
	assert.equal(getChatTopFadeOpacity(0), 0);
	assert.equal(getChatTopFadeOpacity(CHAT_TOP_FADE_DISTANCE_PX / 2), 0.5);
	assert.equal(getChatTopFadeOpacity(CHAT_TOP_FADE_DISTANCE_PX), 1);
	assert.equal(getChatTopFadeOpacity(CHAT_TOP_FADE_DISTANCE_PX * 10), 1);
});

test("getChatTopFadeOpacity treats non-finite offsets as hidden", () => {
	assert.equal(getChatTopFadeOpacity(Number.NaN), 0);
	assert.equal(getChatTopFadeOpacity(Number.POSITIVE_INFINITY), 0);
	assert.equal(getChatTopFadeOpacity(Number.NEGATIVE_INFINITY), 0);
});

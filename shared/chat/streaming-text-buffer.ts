export interface StreamingTextBufferOptions {
	catchUpMs?: number;
	minCharsPerSec?: number;
	defaultFrameMs?: number;
	maxFrameDtMs?: number;
}

export interface StreamingTextBufferSyncInput {
	text: string;
	streaming: boolean;
	key?: string;
	enabled?: boolean;
}

export interface StreamingTextBufferSnapshot {
	text: string;
	pending: boolean;
}

export interface StreamingTextBuffer {
	sync(input: StreamingTextBufferSyncInput): StreamingTextBufferSnapshot;
	step(nowMs: number): StreamingTextBufferSnapshot;
}

const DEFAULT_CATCH_UP_MS = 110;
const DEFAULT_MIN_CHARS_PER_SEC = 90;
const DEFAULT_FRAME_MS = 16;
const DEFAULT_MAX_FRAME_DT_MS = 50;

function alignTextBoundary(text: string, index: number): number {
	let next = Math.min(text.length, Math.max(0, index));
	if (next > 0 && next < text.length) {
		const prevCode = text.charCodeAt(next - 1);
		if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
			next += 1;
		} else if (prevCode === 13 && text.charCodeAt(next) === 10) {
			next += 1;
		}
	}
	return next;
}

export function createStreamingTextBuffer(
	options?: StreamingTextBufferOptions,
): StreamingTextBuffer {
	const catchUpMs = Math.max(1, options?.catchUpMs ?? DEFAULT_CATCH_UP_MS);
	const minCharsPerSec = Math.max(
		1,
		options?.minCharsPerSec ?? DEFAULT_MIN_CHARS_PER_SEC,
	);
	const defaultFrameMs = Math.max(
		1,
		options?.defaultFrameMs ?? DEFAULT_FRAME_MS,
	);
	const maxFrameDtMs = Math.max(
		defaultFrameMs,
		options?.maxFrameDtMs ?? DEFAULT_MAX_FRAME_DT_MS,
	);

	let initialized = false;
	let lastKey: string | undefined;
	let targetText = "";
	let shownLength = 0;
	let lastTickMs: number | null = null;
	let carry = 0;

	const snapTo = (text: string, key: string | undefined) => {
		initialized = true;
		lastKey = key;
		targetText = text;
		shownLength = text.length;
		lastTickMs = null;
		carry = 0;
		return { text, pending: false };
	};

	return {
		sync(input) {
			const { text, streaming, key } = input;
			const enabled = input.enabled ?? true;

			if (!initialized || key !== lastKey || !streaming || !enabled) {
				return snapTo(text, key);
			}

			const shownText =
				shownLength === targetText.length
					? targetText
					: targetText.slice(0, shownLength);
			if (text.length < shownLength || !text.startsWith(shownText)) {
				return snapTo(text, key);
			}

			targetText = text;
			if (shownLength >= targetText.length) {
				lastTickMs = null;
				carry = 0;
				return { text: targetText, pending: false };
			}

			return {
				text: shownText,
				pending: true,
			};
		},

		step(nowMs) {
			const remaining = targetText.length - shownLength;
			if (remaining <= 0) {
				lastTickMs = null;
				carry = 0;
				return { text: targetText, pending: false };
			}

			let dtMs: number;
			if (lastTickMs === null) {
				dtMs = defaultFrameMs;
				lastTickMs = Number.isFinite(nowMs) ? nowMs : 0;
			} else if (!Number.isFinite(nowMs)) {
				dtMs = defaultFrameMs;
			} else {
				dtMs = Math.min(maxFrameDtMs, Math.max(0, nowMs - lastTickMs));
				lastTickMs = nowMs;
			}

			if (dtMs <= 0) {
				return {
					text: targetText.slice(0, shownLength),
					pending: true,
				};
			}

			const ratePerMs = Math.max(remaining / catchUpMs, minCharsPerSec / 1000);
			carry += ratePerMs * dtMs;
			const whole = Math.floor(carry);
			if (whole <= 0) {
				return {
					text: targetText.slice(0, shownLength),
					pending: true,
				};
			}
			carry -= whole;

			shownLength = alignTextBoundary(
				targetText,
				Math.min(targetText.length, shownLength + whole),
			);
			if (shownLength >= targetText.length) {
				lastTickMs = null;
				carry = 0;
				return { text: targetText, pending: false };
			}

			return {
				text: targetText.slice(0, shownLength),
				pending: true,
			};
		},
	};
}

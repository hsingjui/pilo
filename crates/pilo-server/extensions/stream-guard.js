import { PILO_MARKERS } from "./markers.js";

const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const PROGRESS_TIMEOUT_MS = 180_000;
const ABORT_CONFIRMATION_MS = 10_000;
const ABORT_STATUS = PILO_MARKERS.STREAM_GUARD;
const ERROR_PREFIX = "PILO_STREAM_STALLED:";
const TURN_COMPLETED = PILO_MARKERS.TURN_COMPLETED;
const STALL_QUEUE_BARRIER = PILO_MARKERS.STALL_QUEUE_BARRIER;

function clearTimer(current) {
	clearTimeout(current.timer);
	current.timer = undefined;
}

export default function (pi) {
	const configured = Number(process.env.PILO_MODEL_STREAM_IDLE_TIMEOUT_MS);
	const idleTimeoutMs =
		Number.isSafeInteger(configured) &&
		configured > 0 &&
		configured <= 2_147_483_647
			? configured
			: DEFAULT_IDLE_TIMEOUT_MS;
	const holdStalledTurn = process.env.PILO_STALL_QUEUE_BARRIER === "1";
	let running = false;
	let sawAssistant = false;
	let stalled = false;
	let watch;
	let progress;
	let abortAttempt;

	function startWatch(context, timeoutMs, expire) {
		const current = {
			context,
			signal: context.signal,
			timer: undefined,
			onAbort: () => clearTimer(current),
			touch() {
				if (abortAttempt || current.signal?.aborted) return;
				if (typeof current.timer?.refresh === "function") {
					current.timer.refresh();
					return;
				}
				clearTimer(current);
				current.timer = setTimeout(() => expire(current), timeoutMs);
				current.timer.unref?.();
			},
		};
		current.signal?.addEventListener("abort", current.onAbort, { once: true });
		return current;
	}

	function stopWatch(current) {
		if (!current) return;
		clearTimer(current);
		current.signal?.removeEventListener("abort", current.onAbort);
	}

	function stopWatches() {
		stopWatch(watch);
		watch = undefined;
		stopWatch(progress);
		progress = undefined;
	}

	function reportAbort(attempt, status) {
		attempt.ui?.setWidget(ABORT_STATUS, [
			status,
			attempt.reason,
			attempt.lastProgress,
			String(attempt.lastProgressAgeMs),
		]);
	}

	function requestAbort(current, reason, timeoutMs) {
		if (abortAttempt || current.signal?.aborted) return;
		clearTimer(current);
		const attempt = {
			reason,
			timeoutMs,
			ui: current.context.mode === "rpc" ? current.context.ui : undefined,
			lastProgress: progress?.lastKind ?? "none",
			lastProgressAgeMs: progress
				? Math.max(0, Date.now() - progress.lastAt)
				: 0,
		};
		abortAttempt = attempt;
		if (attempt.ui) {
			reportAbort(attempt, "abort_requested");
			attempt.timer = setTimeout(() => {
				if (abortAttempt === attempt) reportAbort(attempt, "abort_unconfirmed");
			}, ABORT_CONFIRMATION_MS);
			attempt.timer.unref?.();
		}
		current.context.abort();
	}

	function finishAbort(status) {
		if (!abortAttempt) return;
		clearTimer(abortAttempt);
		reportAbort(abortAttempt, status);
		abortAttempt = undefined;
	}

	function touchProgress(kind) {
		if (!progress || abortAttempt || progress.signal?.aborted) return;
		progress.lastKind = kind;
		progress.lastAt = Date.now();
		progress.touch();
	}

	// Retries and boundary continuations emit agent_start without before_agent_start.
	pi.on("agent_start", () => {
		stopWatches();
		finishAbort("abort_superseded");
		stalled = false;
		running = true;
	});
	// Pi transforms the main request's context after routing/compaction, even
	// for streams that never emit before_provider_request.
	pi.on("context_with_system", (_event, ctx) => {
		if (!running || ctx.mode !== "rpc" || abortAttempt || ctx.signal?.aborted)
			return;
		stopWatch(progress);
		progress = startWatch(ctx, PROGRESS_TIMEOUT_MS, (current) => {
			if (progress === current)
				requestAbort(current, "progress_idle", PROGRESS_TIMEOUT_MS);
		});
		touchProgress("request_start");
	});
	pi.on("before_provider_request", (_event, ctx) => {
		if (!running || abortAttempt || ctx.signal?.aborted) return;
		stopWatch(watch);
		watch = startWatch(ctx, idleTimeoutMs, (current) => {
			if (watch === current) requestAbort(current, "event_idle", idleTimeoutMs);
		});
		watch.touch();
	});
	pi.on("provider_stream_event", () => watch?.touch());
	pi.on("message_update", (event) => {
		watch?.touch();
		const update = event.assistantMessageEvent;
		if (
			(update?.type === "text_delta" ||
				update?.type === "thinking_delta" ||
				update?.type === "toolcall_delta") &&
			typeof update.delta === "string" &&
			update.delta.length > 0
		) {
			touchProgress(update.type);
		}
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		sawAssistant = true;
		stopWatches();
		if (!abortAttempt || stalled) return;
		// Pi applies the replacement before it checks whether to run tools or
		// drain queued input. A provider can return a normal stop after abort().
		stalled = true;
		const what =
			abortAttempt.reason === "progress_idle"
				? "meaningful model progress"
				: "model events";
		return {
			message: {
				...event.message,
				stopReason: "error",
				// Avoid retryable provider-error wording: never replay a stalled turn.
				errorMessage: `${ERROR_PREFIX} No ${what} for ${abortAttempt.timeoutMs} ms. Pilo stopped this turn. Send a new message to continue.`,
			},
		};
	});
	pi.on("agent_settled", (_event, ctx) => {
		finishAbort(stalled ? "abort_confirmed" : "settled_without_abort");
		const hasAssistant = sawAssistant;
		sawAssistant = false;
		if (hasAssistant && ctx.mode === "rpc") {
			// Pi emits entry_appended for this record before forwarding agent_settled.
			pi.appendEntry(TURN_COMPLETED, { completedAtMs: Date.now() });
		}
	});
	pi.on("agent_end", (_event, ctx) => {
		running = false;
		stopWatches();
		if (stalled && holdStalledTurn && ctx.mode === "rpc") {
			// Server answers this private dialog only after draining in-flight input
			// and clearing the queue. Pi is still streaming for prompt preflight.
			return ctx.ui.confirm(STALL_QUEUE_BARRIER, "");
		}
	});
	for (const event of ["session_start", "session_switch", "session_shutdown"]) {
		pi.on(event, () => {
			running = false;
			sawAssistant = false;
			stalled = false;
			stopWatches();
			if (abortAttempt) clearTimer(abortAttempt);
			abortAttempt = undefined;
		});
	}
}

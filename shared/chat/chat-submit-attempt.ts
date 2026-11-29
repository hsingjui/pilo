/**
 * Where one composer submission is on its way to Pi.
 *
 * ```text
 * pending ──dispatch()──▶ dispatched ──stop()──▶ aborted
 *    └──────────stop()──────────▶ cancelled
 * ```
 *
 * `dispatched` means Pi (or its queue) may already have the input, so a
 * later Stop must abort Pi. A `cancelled` submission never reaches Pi.
 * Both stopped phases are final.
 */
export type ChatSubmitPhase =
	| "pending"
	| "dispatched"
	| "cancelled"
	| "aborted";

export class ChatSubmitAttempt {
	private current: ChatSubmitPhase = "pending";

	get phase(): ChatSubmitPhase {
		return this.current;
	}

	/** The user pressed Stop, before or after dispatch. */
	get stopped(): boolean {
		return this.current === "cancelled" || this.current === "aborted";
	}

	/** Pi may already have the input. */
	get dispatched(): boolean {
		return this.current === "dispatched" || this.current === "aborted";
	}

	/** Hands the input to Pi unless Stop came first; false when stopped. */
	dispatch(): boolean {
		if (this.current === "pending") this.current = "dispatched";
		return this.current === "dispatched";
	}

	/** Stops the submission; true when Pi may have the input and must be aborted. */
	stop(): boolean {
		if (this.current === "pending") this.current = "cancelled";
		else if (this.current === "dispatched") this.current = "aborted";
		return this.dispatched;
	}
}

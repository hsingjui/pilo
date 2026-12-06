import type { NativeHostBackend } from "../client/native-transport";
import { CliUpdateError, type DesktopUpdate } from "./desktop-update";

type UpdateRequest = {
	id: number;
	action: "check" | "install";
	noRestart?: boolean;
	/** Time left to complete it; a later or cancelled request must not trigger actions. */
	expiresInMs: number;
};

const EXPIRED =
	"the update request expired or its caller left before the window handled it";

/**
 * Handles software update requests that local clients (`pilo update`) send to
 * the embedded Host. Restarts only after local IPC has written the success reply.
 */
export async function serveDesktopUpdate(
	pilo: NativeHostBackend,
	update: DesktopUpdate,
	options: {
		restartDelayMs?: number;
		scheduleRestart?: (fn: () => void, delayMs: number) => void;
	} = {},
) {
	const { nextUpdateRequest, updateRequestCurrent, completeUpdateRequest } =
		pilo;
	if (!nextUpdateRequest || !updateRequestCurrent || !completeUpdateRequest) {
		return;
	}
	const scheduleRestart = options.scheduleRestart ?? ((fn: () => void) => fn());

	for (;;) {
		let request: UpdateRequest | null;
		try {
			request = (await nextUpdateRequest.call(pilo)) as UpdateRequest | null;
		} catch (error) {
			console.warn("desktop update bridge stopped:", error);
			return;
		}
		if (!request) return;
		const { id } = request;
		const deadline = Date.now() + request.expiresInMs;
		const current = async () =>
			(await updateRequestCurrent.call(pilo, id)) && Date.now() < deadline;

		let result: unknown = null;
		let errorCode: string | null = null;
		let errorMessage: string | null = null;
		let shouldRestart = false;

		try {
			if (!(await current())) {
				throw new CliUpdateError("unavailable", EXPIRED);
			}
			if (request.action === "check") {
				result = await update.checkForCli();
			} else if (request.action === "install") {
				const outcome = await update.installForCli({
					noRestart: Boolean(request.noRestart),
					isCurrent: current,
				});
				result = outcome.payload;
				shouldRestart = outcome.shouldRestart;
			} else {
				throw new CliUpdateError(
					"invalid_params",
					`unsupported update action: ${String(request.action)}`,
				);
			}
		} catch (caught) {
			if (caught instanceof CliUpdateError) {
				errorCode = caught.code;
				errorMessage = caught.message;
			} else {
				errorCode = "internal";
				errorMessage =
					caught instanceof Error ? caught.message : String(caught);
			}
		}

		try {
			await completeUpdateRequest.call(
				pilo,
				id,
				result,
				errorCode,
				errorMessage,
			);
		} catch (error) {
			console.warn("could not confirm a desktop update request:", error);
			continue;
		}

		if (shouldRestart && errorMessage === null) {
			scheduleRestart(() => {
				void update.restartToInstall();
			}, options.restartDelayMs ?? 0);
		}
	}
}

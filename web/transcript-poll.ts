const WAIT_MS = 15_000;
const RETRY_MS = 500;

export function pollTranscript(
	sessionKey: string,
	poll: (sessionKey: string, waitMs: number) => Promise<boolean>,
): () => void {
	let stopped = false;
	void (async () => {
		for (;;) {
			const synced = await poll(sessionKey, WAIT_MS).catch(() => false);
			if (stopped) return;
			if (!synced) {
				await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
				if (stopped) return;
			}
		}
	})();
	return () => {
		stopped = true;
	};
}

import type { HostClient } from "@shared/api/host-client";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";

export function createTranscriptSubscriptions(
	client: Pick<HostClient, "subscribeSession">,
	chat: Pick<ChatTranscriptStore, "receiveSessionPatches" | "resync">,
) {
	const subscriptions = new Map<string, () => void>();
	return {
		watch(keys: readonly string[]) {
			const watched = new Set(keys);
			for (const [key, stop] of subscriptions) {
				if (watched.has(key)) continue;
				stop();
				subscriptions.delete(key);
			}
			for (const key of watched) {
				if (subscriptions.has(key)) continue;
				subscriptions.set(
					key,
					client.subscribeSession(key, 0, (message) => {
						if (message.type === "session.patch")
							chat.receiveSessionPatches([message]);
						else if (message.type === "session.snapshot") void chat.resync(key);
					}),
				);
			}
		},
		dispose() {
			for (const stop of subscriptions.values()) stop();
			subscriptions.clear();
		},
	};
}

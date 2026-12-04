import type { HostClient } from "@shared/api/host-client";
import type { TranscriptOperation } from "@shared/api/host-methods";

export async function waitForTranscriptPatch(
	client: HostClient,
	sessionKey: string,
	since: number,
	stop: (op: TranscriptOperation) => boolean,
): Promise<number> {
	for (;;) {
		const result = await client.syncSession(sessionKey, since, 1_000);
		if (result.type !== "session.patch")
			throw new Error(`lost transcript patches after ${since}`);
		for (const patch of result.patches) {
			since = patch.version;
			if (patch.kind !== "transcript") continue;
			const { ops } = patch.body as { ops: TranscriptOperation[] };
			if (ops.some(stop)) return since;
		}
	}
}

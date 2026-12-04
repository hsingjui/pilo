import { HostClient } from "@shared/api/host-client";
import { HttpTransport, type CursorStore } from "@shared/api/host-transport";

const EVENT_CURSOR_PREFIX = "pilo.web.eventCursor:";

function createWebCursorStore(): CursorStore {
	return {
		getCursor(hostId: string): number {
			try {
				const raw = window.localStorage.getItem(
					`${EVENT_CURSOR_PREFIX}${hostId}`,
				);
				if (!raw) return 0;
				const parsed = Number(raw);
				return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
			} catch {
				return 0;
			}
		},
		setCursor(hostId: string, sequence: number): void {
			try {
				window.localStorage.setItem(
					`${EVENT_CURSOR_PREFIX}${hostId}`,
					String(sequence),
				);
			} catch {
				// Ignore storage failures.
			}
		},
	};
}

export function createWebHostClient(
	token: string,
	onAuthExpired: () => void,
): { transport: HttpTransport; client: HostClient } {
	const transport = new HttpTransport({
		origin: window.location.origin,
		tokens: {
			getToken: () => token,
		},
		cursors: createWebCursorStore(),
		onUnauthorized: onAuthExpired,
	});
	const client = new HostClient(transport, { includeBootstrapUiState: true });
	return { transport, client };
}

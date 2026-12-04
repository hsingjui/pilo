/**
 * Canonical Pi private extension marker identifiers (`pilo.<channel>.v<N>`)
 * and centralized parsing, including one-release-cycle compatibility for
 * legacy `pilo-model-catalog:*` markers emitted by older remote servers.
 */
export const PILO_MARKERS = {
	STREAM_GUARD: "pilo.stream-guard.v1",
	TURN_COMPLETED: "pilo.turn-completed.v1",
	STALL_QUEUE_BARRIER: "pilo.stall-queue-barrier.v1",
	CACHE_KEEP_ALIVE: "pilo.cache-keep-alive.v1",
	NEXT_PROMPT: "pilo.next-prompt.v1",
	NEXT_PROMPT_READY: "pilo.next-prompt.ready.v1",
	MODEL_CATALOG: "pilo.model-catalog.v1",
	MODEL_CATALOG_ERROR: "pilo.model-catalog-error.v1",
} as const;

export type PiloMarker = (typeof PILO_MARKERS)[keyof typeof PILO_MARKERS];

export const LEGACY_PILO_MARKERS = {
	MODEL_CATALOG: "pilo-model-catalog:v1",
	MODEL_CATALOG_ERROR: "pilo-model-catalog:error",
} as const;

export interface ParsedPiloMarker {
	channel: string;
	version: number;
}

const MAX_U32 = 0xffff_ffff;
const CHANNEL_SEGMENT_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const VERSION_PATTERN = /^[1-9][0-9]*$/;

function isValidChannel(channel: string): boolean {
	if (channel.length === 0) return false;
	return channel
		.split(".")
		.every((segment) => CHANNEL_SEGMENT_PATTERN.test(segment));
}

export function parseMarker(value: string): ParsedPiloMarker | null {
	if (value === LEGACY_PILO_MARKERS.MODEL_CATALOG) {
		return { channel: "model-catalog", version: 1 };
	}
	if (value === LEGACY_PILO_MARKERS.MODEL_CATALOG_ERROR) {
		return { channel: "model-catalog-error", version: 1 };
	}
	if (!value.startsWith("pilo.")) return null;
	const rest = value.slice("pilo.".length);
	const versionIndex = rest.lastIndexOf(".v");
	if (versionIndex <= 0) return null;
	const channel = rest.slice(0, versionIndex);
	const versionStr = rest.slice(versionIndex + 2);
	if (!isValidChannel(channel) || !VERSION_PATTERN.test(versionStr)) {
		return null;
	}
	const version = Number(versionStr);
	if (!Number.isSafeInteger(version) || version < 1 || version > MAX_U32) {
		return null;
	}
	return { channel, version };
}

export function matchesMarker(
	value: string | null | undefined,
	canonical: PiloMarker,
): boolean {
	if (!value) return false;
	if (value === canonical) return true;
	const parsed = parseMarker(value);
	const expected = parseMarker(canonical);
	return (
		parsed !== null &&
		expected !== null &&
		parsed.channel === expected.channel &&
		parsed.version === expected.version
	);
}

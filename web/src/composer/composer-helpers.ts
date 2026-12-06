import { HostApiError } from "@shared/api/host-methods";

export interface PersistedDraft {
	value: string;
	mentions: string[];
}

const DRAFTS_STORAGE_KEY = "pilo.web.drafts.v1";
const MAX_PERSISTED_DRAFTS = 30;

export const DEFAULT_SEND_RETRY_DELAYS_MS: readonly number[] = [250, 750];

export function readPersistedDrafts(): Record<string, PersistedDraft> {
	if (typeof window === "undefined") return {};
	try {
		const raw = window.sessionStorage.getItem(DRAFTS_STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object"
			? (parsed as Record<string, PersistedDraft>)
			: {};
	} catch {
		return {};
	}
}

export function writePersistedDraft(
	sessionKey: string,
	value: string,
	mentions: readonly string[],
): void {
	if (typeof window === "undefined") return;
	try {
		const all = readPersistedDrafts();
		if (!value.trim() && mentions.length === 0) {
			delete all[sessionKey];
		} else {
			all[sessionKey] = { value, mentions: [...mentions] };
			const keys = Object.keys(all);
			if (keys.length > MAX_PERSISTED_DRAFTS) {
				for (const oldKey of keys.slice(
					0,
					keys.length - MAX_PERSISTED_DRAFTS,
				)) {
					delete all[oldKey];
				}
			}
		}
		window.sessionStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(all));
	} catch {
		// Ignore sessionStorage errors.
	}
}

export function readPromptDisposition(
	rpcResult: { response: unknown } | null,
): "started" | "queued" | "handled" | undefined {
	const raw = rpcResult?.response;
	if (!raw || typeof raw !== "object") return undefined;
	const record = raw as Record<string, unknown>;
	const nested =
		record.data && typeof record.data === "object"
			? (record.data as Record<string, unknown>).disposition
			: undefined;
	const value = record.disposition ?? nested;
	if (value === "started" || value === "queued" || value === "handled") {
		return value;
	}
	return undefined;
}

export function isRejectedSendError(error: unknown): boolean {
	return (
		error instanceof HostApiError &&
		(error.code === "conflict" ||
			error.code === "invalid_params" ||
			error.code === "unauthorized" ||
			error.code === "forbidden" ||
			error.code === "not_found")
	);
}

export function isRetryableSendError(error: unknown): boolean {
	if (error instanceof HostApiError) {
		if (error.retryable) return true;
		return error.code === "internal";
	}
	return true;
}

export function waitMs(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

export function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const raw = typeof reader.result === "string" ? reader.result : "";
			const comma = raw.indexOf(",");
			resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
		};
		reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
		reader.readAsDataURL(file);
	});
}

export function formatOutgoingText(
	text: string,
	mentions: readonly string[],
): string {
	const trimmed = text.trim();
	if (mentions.length === 0) return trimmed;
	const prefix = mentions.map((path) => `@${path}`).join(" ");
	return trimmed ? `${prefix}\n\n${trimmed}` : prefix;
}

export function parseBuiltInSlashCommand(
	text: string,
	hasAttachments: boolean,
): { type: "new" } | { type: "compact"; instructions?: string } | null {
	if (hasAttachments) return null;
	const trimmed = text.trim();
	if (trimmed === "/new") return { type: "new" };
	if (trimmed === "/compact") return { type: "compact" };
	if (trimmed.startsWith("/compact ")) {
		const instructions = trimmed.slice("/compact ".length).trim();
		return {
			type: "compact",
			...(instructions ? { instructions } : {}),
		};
	}
	return null;
}

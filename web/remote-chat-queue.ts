import { isRecord } from "@shared/api/host-transport-support";
import { hostStorageKey, hostStoragePrefix } from "@shared/host-id";
import { randomId } from "@shared/random-id";
import type {
	ChatQueuePersistence,
	RetainedQueueEntry,
} from "../app/state/chat-queue-store";
import { browserPage, type browserSessionStorage } from "./web-remote-browser";

export { ChatQueueStore as RemoteChatQueue } from "../app/state/chat-queue-store";

const documentOwners = new WeakMap<
	NonNullable<ReturnType<typeof browserSessionStorage>>,
	Map<string, string>
>();
const QUEUE_OWNER_HANDOFF_PREFIX = "resume:";

function isRetainedQueueEntry(value: unknown): value is RetainedQueueEntry {
	if (!isRecord(value) || !isRecord(value.submission)) return false;
	const { kind, submission } = value;
	return (
		(kind === "steer" || kind === "follow_up") &&
		typeof submission.text === "string" &&
		(submission.message === undefined ||
			typeof submission.message === "string") &&
		Array.isArray(submission.images) &&
		submission.images.every(
			(image: unknown) =>
				isRecord(image) &&
				typeof image.id === "string" &&
				typeof image.name === "string" &&
				typeof image.data === "string" &&
				typeof image.mimeType === "string" &&
				typeof image.size === "number",
		)
	);
}

export function createWebQueuePersistence(
	storage: ReturnType<typeof browserSessionStorage>,
	hostId: string,
	deviceId: string | undefined,
): ChatQueuePersistence | undefined {
	if (!storage || !deviceId) return undefined;
	const ownerKey = hostStorageKey(hostId, `pilo.web.queueOwner.v1:${deviceId}`);
	const queuePrefix = (owner: string) =>
		hostStoragePrefix(hostId, `pilo.web.queue.v1:${owner}`);
	let owner: string;
	try {
		const page = browserPage();
		if (!page.addEventListener) return undefined;
		const saved = storage.getItem(ownerKey);
		const owners = documentOwners.get(storage) ?? new Map<string, string>();
		const resume = saved?.startsWith(QUEUE_OWNER_HANDOFF_PREFIX)
			? saved.slice(QUEUE_OWNER_HANDOFF_PREFIX.length)
			: undefined;
		if (saved && owners.get(ownerKey) === saved) {
			owner = saved;
		} else {
			// A duplicate copies storage but not the departing document's pagehide.
			owner = resume && resume.length <= 64 ? resume : randomId();
			if (saved && !resume && saved.length <= 64) {
				const abandoned = queuePrefix(saved);
				for (let index = storage.length - 1; index >= 0; index -= 1) {
					const key = storage.key(index);
					if (key?.startsWith(abandoned)) storage.removeItem(key);
				}
			}
			storage.setItem(ownerKey, owner);
			page.addEventListener("pagehide", (event?: { persisted: boolean }) => {
				if (event?.persisted) return;
				try {
					if (storage.getItem(ownerKey) === owner) {
						storage.setItem(ownerKey, QUEUE_OWNER_HANDOFF_PREFIX + owner);
					}
				} catch {
					// If handoff fails, the next document starts without edit rights.
				}
			});
			owners.set(ownerKey, owner);
			documentOwners.set(storage, owners);
		}
	} catch {
		return undefined;
	}
	const prefix = queuePrefix(owner);
	return {
		owner,
		*read() {
			try {
				for (let index = 0; index < storage.length; index += 1) {
					const key = storage.key(index);
					if (!key?.startsWith(prefix)) continue;
					let entries: unknown;
					try {
						entries = JSON.parse(storage.getItem(key) ?? "null");
					} catch {
						continue;
					}
					if (
						Array.isArray(entries) &&
						entries.length > 0 &&
						entries.every(isRetainedQueueEntry)
					) {
						yield [key.slice(prefix.length), entries];
					}
				}
			} catch {
				// An unavailable session store must not block the workspace.
			}
		},
		write(sessionKey, entries) {
			const key = prefix + sessionKey;
			try {
				// Never leave an older partial queue behind if the new one exceeds quota.
				storage.removeItem(key);
				if (entries.length) storage.setItem(key, JSON.stringify(entries));
			} catch {
				// Pi still owns the live queue; unmatched entries stay read-only.
			}
		},
	};
}

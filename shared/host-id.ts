export const LOCAL_HOST_ID = "local";

export function hostStorageKey(hostId: string, key: string): string {
	return `${key}@${hostId}`;
}

export type KeyValueStorage = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
};

type AsyncKeyValueStorage = {
	[Method in keyof KeyValueStorage]: (
		...args: Parameters<KeyValueStorage[Method]>
	) => Promise<ReturnType<KeyValueStorage[Method]>>;
};

export async function readMigratedStorage(
	storage: AsyncKeyValueStorage,
	key: string,
	legacyKey?: string,
): Promise<string | null> {
	const current = await storage.getItem(key);
	if (current !== null || legacyKey === undefined) return current;
	const legacy = await storage.getItem(legacyKey);
	if (legacy === null) return null;
	let value = legacy;
	try {
		const latest = await storage.getItem(key);
		if (latest !== null) return latest;
		await storage.setItem(key, legacy);
		const saved = await storage.getItem(key);
		if (saved === null) return value;
		value = saved;
		await storage.removeItem(legacyKey);
	} catch {
		// Keep the legacy value usable even if storage refuses the migration.
	}
	return value;
}

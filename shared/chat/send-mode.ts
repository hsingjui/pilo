export type PersistedComposerSendMode = "steer" | "follow_up";
export type ComposerSendMode = PersistedComposerSendMode | "send_now";

export const DEFAULT_COMPOSER_SEND_MODE: PersistedComposerSendMode = "steer";

export function isPersistedComposerSendMode(
	value: unknown,
): value is PersistedComposerSendMode {
	return value === "steer" || value === "follow_up";
}

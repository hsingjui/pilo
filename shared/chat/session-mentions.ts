export type SessionMention = {
	connectionId: string;
	projectId: string;
	path: string;
	title: string;
	projectName: string;
	updatedAt: number;
};

export function sessionMentionValue(path: string) {
	if (/[\r\n"]/.test(path)) return `@${JSON.stringify(path)}`;
	// Keep Windows separators literal, just like existing file mentions.
	return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

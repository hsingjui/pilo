export interface ChatWorkPreferences {
	collapseCompletedActivity: boolean;
	compactOutput: boolean;
	showWorkDuration: boolean;
}

export const DEFAULT_WORK_PREFERENCES: ChatWorkPreferences = {
	collapseCompletedActivity: true,
	compactOutput: false,
	showWorkDuration: true,
};

export const LARGE_TEXT_PREVIEW_CHARS = 8_000;

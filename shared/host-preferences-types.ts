import type { PiThinkingLevel } from "@shared/api/pi-runtime-types";
import type { AppLocale } from "@shared/i18n/locale-types";
import type {
	CodeFontSize,
	MonospaceFontFamily,
	PageFontFamily,
	ReadingFontSize,
	TerminalFontSize,
	UiFontSize,
} from "./font-settings-types";
import type { KeyboardShortcutMap } from "./keyboard-shortcuts-types";

export type SendMessageShortcut = "enter" | "mod-enter";

export type PiloPreferences = {
	defaultWorkspaceVisibility: Record<string, boolean>;
	sendMessageShortcut: SendMessageShortcut;
	/** Global default thinking level for new chats and model switches; null follows Pi. Older Hosts omit it. */
	defaultThinkingLevel?: PiThinkingLevel | null;
	keyboardShortcuts: KeyboardShortcutMap;
	collapseCompletedActivity: boolean;
	collapseLongMessages: boolean;
	compactOutput: boolean;
	showWorkDuration: boolean;
	/** Older Hosts omit this preference. */
	showSessionTime?: boolean;
	showPluginNotifications: boolean;
	desktopNotifications: boolean;
	developerMode: boolean;
	pageFontFamily: PageFontFamily;
	uiFontSize: UiFontSize;
	readingFontFamily: PageFontFamily;
	readingFontSize: ReadingFontSize;
	/** Desktop formula size as a percentage of the native default; older Hosts omit it. */
	mathFontScale?: number;
	codeFontFamily: MonospaceFontFamily;
	codeFontSize: CodeFontSize;
	terminalFontFamily: MonospaceFontFamily;
	terminalFontSize: TerminalFontSize;
};

export type HostPreferenceValues = PiloPreferences & { locale: AppLocale };
export type PreferencesSnapshot = {
	revision: number;
	values: HostPreferenceValues;
};
export type PreferencePatch = Partial<
	Omit<HostPreferenceValues, "keyboardShortcuts">
> & { keyboardShortcuts?: Partial<PiloPreferences["keyboardShortcuts"]> };

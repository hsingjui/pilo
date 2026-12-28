import { type Accessor, computed, View } from "nsh";

import {
	PI_THINKING_LEVELS,
	type PiThinkingLevel,
} from "@shared/api/pi-runtime-types";
import { userErrorMessage } from "@shared/app-error";
import { isAppLocale } from "@shared/i18n/locale-types";
import type { PreferencePatch } from "@shared/host-preferences-types";
import { piThinkingLevelLabel } from "@shared/pi-model-selection";
import { AppToaster, showToast } from "../ui/app-toasts";
import type { DesktopWindowShell } from "../shell/desktop-shell";
import type { AppState } from "../state/app-state";
import { t } from "../state/i18n";
import { Select } from "../ui/select";
import { Switch } from "../ui/switch";
import { DesktopStartupSection } from "./desktop-startup-section";
import { SettingsRow, SettingsSection } from "./layout";
import type { SettingsClient } from "./settings-dialog";

const FOLLOW_PI_THINKING = "__follow_pi__";

export function PreferencesPane(props: {
	state: Accessor<AppState>;
	client: Pick<SettingsClient, "savePreferences">;
	desktop?: DesktopWindowShell;
}) {
	const toasts = AppToaster();
	const values = () => props.state().preferences?.values;
	const supportsSessionTime = computed(
		() => typeof values()?.showSessionTime === "boolean",
	);
	const supportsDefaultThinking = computed(() => {
		const current = values();
		return current !== undefined && "defaultThinkingLevel" in current;
	});
	const save = (patch: PreferencePatch) => {
		void props.client.savePreferences(patch).catch((error: unknown) => {
			console.error(t("settings.preferencesSaveFailed"), error);
			showToast(toasts, {
				variant: "error",
				title: t("settings.preferencesSaveFailed"),
				description: userErrorMessage(error),
			});
		});
	};
	const sendShortcut = (value: string | null) => {
		if (value === "enter" || value === "mod-enter")
			save({ sendMessageShortcut: value });
	};
	const defaultThinking = (value: string | null) => {
		if (value === FOLLOW_PI_THINKING) {
			save({ defaultThinkingLevel: null });
		} else if (value && PI_THINKING_LEVELS.includes(value as PiThinkingLevel)) {
			save({ defaultThinkingLevel: value as PiThinkingLevel });
		}
	};
	const locale = (value: string | null) => {
		if (isAppLocale(value)) save({ locale: value });
	};
	return (
		<View class="gap-3">
			<SettingsSection title={t("settings.conversation")}>
				<SettingsRow label={t("settings.sendShortcut")}>
					<Select
						testID="settings-send-shortcut"
						size="sm"
						class="w-[180px]"
						items={[
							{ value: "enter", title: "Enter" },
							{ value: "mod-enter", title: "Ctrl/⌘ + Enter" },
						]}
						value={values()?.sendMessageShortcut ?? "enter"}
						onChange={(event) => sendShortcut(event.value)}
					/>
				</SettingsRow>
				{() =>
					supportsDefaultThinking() ? (
						<SettingsRow label={t("settings.defaultThinkingLevel")}>
							<Select
								testID="settings-default-thinking"
								size="sm"
								class="w-[180px]"
								items={[
									{
										value: FOLLOW_PI_THINKING,
										title: t("settings.defaultThinkingFollowPi"),
									},
									...PI_THINKING_LEVELS.map((level) => ({
										value: level,
										title: piThinkingLevelLabel(level),
									})),
								]}
								value={values()?.defaultThinkingLevel ?? FOLLOW_PI_THINKING}
								onChange={(event) => defaultThinking(event.value)}
							/>
						</SettingsRow>
					) : null
				}
				<SettingsRow label={t("settings.collapseLongMessages")}>
					<Switch
						testID="settings-collapse-long"
						checked={values()?.collapseLongMessages ?? false}
						onChange={(event) => save({ collapseLongMessages: event.checked })}
					/>
				</SettingsRow>
				<SettingsRow label={t("settings.collapseWork")}>
					<Switch
						testID="settings-collapse-work"
						checked={values()?.collapseCompletedActivity ?? false}
						onChange={(event) =>
							save({ collapseCompletedActivity: event.checked })
						}
					/>
				</SettingsRow>
				<SettingsRow label={t("settings.compactOutput")}>
					<Switch
						testID="settings-compact-output"
						checked={values()?.compactOutput ?? false}
						onChange={(event) => save({ compactOutput: event.checked })}
					/>
				</SettingsRow>
				{() =>
					supportsSessionTime() ? (
						<SettingsRow label={t("settings.showSessionTime")}>
							<Switch
								testID="settings-show-session-time"
								accessibilityLabel={t("settings.showSessionTime")}
								checked={values()?.showSessionTime ?? false}
								onChange={(event) => save({ showSessionTime: event.checked })}
							/>
						</SettingsRow>
					) : null
				}
				<SettingsRow label={t("settings.language")}>
					<Select
						testID="settings-language"
						size="sm"
						class="w-[180px]"
						items={[
							{ value: "zh-CN", title: t("settings.languageChinese") },
							{ value: "en-US", title: t("settings.languageEnglish") },
						]}
						value={values()?.locale ?? "en-US"}
						onChange={(event) => locale(event.value)}
					/>
				</SettingsRow>
			</SettingsSection>
			<DesktopStartupSection desktop={props.desktop} />
		</View>
	);
}

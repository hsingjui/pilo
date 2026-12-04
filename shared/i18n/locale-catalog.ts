import type { AppLocale } from "./locale-types.ts";
import enUS from "./resources/en-US.ts";
import zhCN from "./resources/zh-CN.ts";

export type LocaleMessages = {
	readonly [key: string]: string | LocaleMessages;
};

const catalogs: Record<AppLocale, LocaleMessages> = {
	"en-US": enUS,
	"zh-CN": zhCN,
};

export function getLocaleMessages(
	locale: AppLocale,
): LocaleMessages | undefined {
	return catalogs[locale];
}

export function isLocaleMessagesLoaded(locale: AppLocale): boolean {
	return catalogs[locale] !== undefined;
}

export function loadLocaleMessages(_locale: AppLocale): Promise<boolean> {
	return Promise.resolve(true);
}

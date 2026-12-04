import { platform, locale as systemLocale, signal } from "nsh";
import { setLocale } from "nsh/i18n";

import {
	resolveInitialLocale,
	type AppLocale,
} from "@shared/i18n/locale-types.ts";
import {
	isTranslationLocaleLoaded,
	loadTranslationLocale,
	setTranslationLocale,
	t as translate,
} from "@shared/i18n/translate.ts";

const WEB_LOCALE_KEY = "pilo.web.locale.v1";
const shownLocale = signal<AppLocale>("en-US");
const localeRevision = signal(0);
const settledFailedLocales = new Set<AppLocale>();

function readBrowserLocaleSync(): string | null {
	if (platform.os !== "web") return null;
	try {
		const storage = (
			globalThis as {
				localStorage?: { getItem(key: string): string | null };
			}
		).localStorage;
		return storage?.getItem(WEB_LOCALE_KEY) ?? null;
	} catch {
		return null;
	}
}

function writeBrowserLocaleSync(locale: AppLocale): void {
	if (platform.os !== "web") return;
	try {
		const storage = (
			globalThis as {
				localStorage?: { setItem(key: string, value: string): void };
			}
		).localStorage;
		storage?.setItem(WEB_LOCALE_KEY, locale);
	} catch {
		// Ignore storage write failures in private/sandboxed browsing contexts.
	}
}

/** The language the app shows (reactive). */
export const appLocale = (): AppLocale => shownLocale();

/** True once the current locale catalog has loaded (or failed open on Web). */
export function isAppLocaleReady(): boolean {
	const locale = shownLocale();
	localeRevision();
	return isTranslationLocaleLoaded(locale) || settledFailedLocales.has(locale);
}

/** Uses the stored locale if supported, otherwise the cached web locale or system locale. */
export function initializeI18n(storedLocale?: unknown): AppLocale {
	const candidate =
		storedLocale !== undefined ? storedLocale : readBrowserLocaleSync();
	const locale = resolveInitialLocale(candidate, systemLocale());
	setAppLocale(locale);
	return locale;
}

export function setAppLocale(locale: AppLocale): void {
	setTranslationLocale(locale);
	setLocale(locale);
	writeBrowserLocaleSync(locale);
	shownLocale.set(locale);
	if (!isTranslationLocaleLoaded(locale)) {
		void loadTranslationLocale(locale).then((ok) => {
			if (!ok) settledFailedLocales.add(locale);
			else settledFailedLocales.delete(locale);
			localeRevision.update((count) => count + 1);
		});
	}
}

/** Reads the locale and catalog signals so translated views update when either changes. */
export function t(...args: Parameters<typeof translate>): string {
	shownLocale();
	localeRevision();
	return translate(...args);
}

import type { AppLocale } from "./locale-types.ts";

export type LocaleMessages = {
	readonly [key: string]: string | LocaleMessages;
};

const loaded: Partial<Record<AppLocale, LocaleMessages>> = {};
const inflight: Partial<Record<AppLocale, Promise<boolean>>> = {};

const loaders: Record<AppLocale, () => Promise<{ default: LocaleMessages }>> = {
	"en-US": () => import("./resources/en-US.ts"),
	"zh-CN": () => import("./resources/zh-CN.ts"),
};

export function getLocaleMessages(
	locale: AppLocale,
): LocaleMessages | undefined {
	return loaded[locale];
}

export function isLocaleMessagesLoaded(locale: AppLocale): boolean {
	return loaded[locale] !== undefined;
}

export function loadLocaleMessages(locale: AppLocale): Promise<boolean> {
	if (loaded[locale]) return Promise.resolve(true);
	const pending = inflight[locale];
	if (pending) return pending;
	const promise = loaders[locale]()
		.then(
			(mod) => {
				loaded[locale] = mod.default;
				return true;
			},
			() => false,
		)
		.finally(() => {
			if (inflight[locale] === promise) delete inflight[locale];
		});
	inflight[locale] = promise;
	return promise;
}

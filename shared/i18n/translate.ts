import {
	getLocaleMessages,
	isLocaleMessagesLoaded,
	loadLocaleMessages,
	type LocaleMessages,
} from "@pilo-i18n-catalog";

import type { AppLocale } from "./locale-types.ts";
import type enUS from "./resources/en-US.ts";

type Messages = LocaleMessages;
type MessageKey<T> = {
	[K in keyof T & string]: T[K] extends string
		? K extends `${infer Base}_${"zero" | "one" | "other"}`
			? K | Base
			: K
		: `${K}.${MessageKey<T[K]>}`;
}[keyof T & string];
type Values = Readonly<
	Record<string, string | number | boolean | null | undefined>
>;

function lookup(messages: Messages, key: string): string | undefined {
	let message: string | Messages | undefined = messages;
	for (const part of key.split(".")) {
		if (typeof message !== "object" || !Object.hasOwn(message, part)) return;
		message = message[part];
	}
	return typeof message === "string" ? message : undefined;
}

function resolveInMessages(
	messages: Messages | undefined,
	language: AppLocale,
	key: string,
	values?: Values,
): string | undefined {
	if (!messages) return undefined;
	const count = values?.count;
	if (typeof count === "number") {
		const category =
			language === "en-US" && Math.abs(count) === 1 ? "one" : "other";
		const zero = count === 0 ? lookup(messages, `${key}_zero`) : undefined;
		return (
			zero ?? lookup(messages, `${key}_${category}`) ?? lookup(messages, key)
		);
	}
	return lookup(messages, key);
}

function formatMessage(message: string, values?: Values): string {
	if (!values) return message;
	return message.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, name: string) =>
		Object.hasOwn(values, name) ? String(values[name] ?? "") : placeholder,
	);
}

export function createTranslator<const English extends Messages>(resources: {
	"en-US": English;
	"zh-CN": Messages;
}) {
	return (
		locale: AppLocale,
		key: MessageKey<English>,
		values?: Values,
	): string => {
		const message =
			resolveInMessages(resources[locale], locale, key, values) ??
			(locale === "zh-CN"
				? resolveInMessages(resources["en-US"], "en-US", key, values)
				: undefined) ??
			key;
		return formatMessage(message, values);
	};
}

let currentLocale: AppLocale = "en-US";

export function setTranslationLocale(locale: AppLocale): void {
	currentLocale = locale;
}

export function isTranslationLocaleLoaded(locale: AppLocale): boolean {
	return isLocaleMessagesLoaded(locale);
}

export function loadTranslationLocale(locale: AppLocale): Promise<boolean> {
	return loadLocaleMessages(locale);
}

export function t(key: MessageKey<typeof enUS>, values?: Values): string {
	const message =
		resolveInMessages(
			getLocaleMessages(currentLocale),
			currentLocale,
			key,
			values,
		) ??
		(currentLocale === "zh-CN"
			? resolveInMessages(getLocaleMessages("en-US"), "en-US", key, values)
			: undefined) ??
		key;
	return formatMessage(message, values);
}

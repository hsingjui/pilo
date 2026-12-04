import assert from "node:assert/strict";
import test from "node:test";

import {
	getLocaleMessages as getLazyLocaleMessages,
	isLocaleMessagesLoaded as isLazyLocaleLoaded,
	loadLocaleMessages as loadLazyLocale,
} from "../../shared/i18n/locale-catalog-lazy.ts";
import {
	isAppLocale,
	resolveInitialLocale,
} from "../../shared/i18n/locale-types.ts";
import { setTranslationLocale, t } from "../../shared/i18n/translate.ts";

test("accepts only the two supported locales", () => {
	assert.equal(isAppLocale("zh-CN"), true);
	assert.equal(isAppLocale("en-US"), true);
	assert.equal(isAppLocale("zh-TW"), false);
	assert.equal(isAppLocale("system"), false);
});

test("stored valid locale wins over system language", () => {
	assert.equal(resolveInitialLocale("en-US", "zh-CN"), "en-US");
	assert.equal(resolveInitialLocale("zh-CN", "en-US"), "zh-CN");
});

test("Chinese system languages resolve to Simplified Chinese", () => {
	assert.equal(resolveInitialLocale(null, "zh-CN"), "zh-CN");
	assert.equal(resolveInitialLocale(null, "ZH-tw"), "zh-CN");
});

test("non-Chinese and invalid stored locales resolve to English", () => {
	assert.equal(resolveInitialLocale(null, "en-US"), "en-US");
	assert.equal(resolveInitialLocale("system", "fr-FR"), "en-US");
	assert.equal(resolveInitialLocale("zh-TW", "de-DE"), "en-US");
	assert.equal(resolveInitialLocale(null, undefined), "en-US");
});

test("eager translator stays synchronous for both locales", () => {
	setTranslationLocale("zh-CN");
	assert.equal(t("app.selectProject"), "选择项目");
	setTranslationLocale("en-US");
	assert.equal(t("app.selectProject"), "Select a project");
});

test("lazy locale catalog loads only requested locales on demand", async () => {
	assert.equal(isLazyLocaleLoaded("zh-CN"), false);
	assert.equal(getLazyLocaleMessages("zh-CN"), undefined);

	const [first, second] = await Promise.all([
		loadLazyLocale("zh-CN"),
		loadLazyLocale("zh-CN"),
	]);
	assert.equal(first, true);
	assert.equal(second, true);
	assert.equal(isLazyLocaleLoaded("zh-CN"), true);
	assert.equal(isLazyLocaleLoaded("en-US"), false);
	assert.ok(getLazyLocaleMessages("zh-CN"));

	assert.equal(await loadLazyLocale("en-US"), true);
	assert.equal(isLazyLocaleLoaded("en-US"), true);
	assert.ok(getLazyLocaleMessages("en-US"));
});

import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { initializeI18n, setAppLocale, t } from "../../app/state/i18n.ts";
import {
	__setLifecycleForTesting,
	batch,
	cleanup,
	computed,
	context,
	createScope,
	effect,
	lifecycle,
	locale,
	platform,
	setLocale,
	signal,
	Storage,
	untracked,
} from "../../web/src/reactive/index.ts";
import { useSignal } from "../../web/src/reactive/react.ts";

test("signal reads, sets, updates, peeks, and deduplicates equal writes", () => {
	const count = signal(1);
	const seen: number[] = [];
	const stop = effect(() => {
		seen.push(count());
	});

	assert.equal(count(), 1);
	assert.equal(count.peek(), 1);
	assert.deepEqual(seen, [1]);

	count.set(1);
	assert.deepEqual(seen, [1]);

	count.set(2);
	count.update((n) => n + 3);
	assert.equal(count(), 5);
	assert.deepEqual(seen, [1, 2, 5]);

	stop();
	count.set(9);
	assert.deepEqual(seen, [1, 2, 5]);
});

test("signal supports custom equals and equals: false", () => {
	const byId = signal(
		{ id: 1, label: "a" },
		{ equals: (a, b) => a.id === b.id },
	);
	const seenById: string[] = [];
	const stopById = effect(() => {
		seenById.push(byId().label);
	});
	byId.set({ id: 1, label: "b" });
	assert.deepEqual(seenById, ["a"]);
	byId.set({ id: 2, label: "c" });
	assert.deepEqual(seenById, ["a", "c"]);
	stopById();

	const always = signal(1, { equals: false });
	let runs = 0;
	const stopAlways = effect(() => {
		always();
		runs += 1;
	});
	always.set(1);
	always.set(1);
	assert.equal(runs, 3);
	stopAlways();
});

test("computed derives lazily, memoizes, and supports custom equals", () => {
	const first = signal("Ada");
	const last = signal("Lovelace");
	let evaluations = 0;
	const full = computed(() => {
		evaluations += 1;
		return `${first()} ${last()}`;
	});

	assert.equal(evaluations, 0);
	assert.equal(full(), "Ada Lovelace");
	assert.equal(full(), "Ada Lovelace");
	assert.equal(evaluations, 1);

	first.set("Grace");
	assert.equal(full(), "Grace Lovelace");
	assert.equal(evaluations, 2);

	const versioned = computed(() => ({ key: first(), len: last().length }), {
		equals: (a, b) => a.key === b.key && a.len === b.len,
	});
	let downstreamRuns = 0;
	const stop = effect(() => {
		versioned();
		downstreamRuns += 1;
	});
	assert.equal(downstreamRuns, 1);
	last.set("Hopper!!"); // length 8 === "Lovelace".length
	assert.equal(downstreamRuns, 1);
	last.set("Hopper"); // length 6 !== 8
	assert.equal(downstreamRuns, 2);
	stop();
});

test("batch coalesces multiple signal writes into a single effect run", () => {
	const a = signal(1);
	const b = signal(2);
	const sums: number[] = [];
	const stop = effect(() => {
		sums.push(a() + b());
	});

	batch(() => {
		a.set(10);
		b.set(20);
	});

	assert.deepEqual(sums, [3, 30]);
	stop();
});

test("untracked reads signals without creating dependencies", () => {
	const tracked = signal(1);
	const ignored = signal(10);
	const seen: number[] = [];
	const stop = effect(() => {
		seen.push(tracked() + untracked(() => ignored()));
	});

	ignored.set(20);
	assert.deepEqual(seen, [11]);

	tracked.set(2);
	assert.deepEqual(seen, [11, 22]);
	stop();
});

test("effect runs cleanup() and returned disposers in LIFO order before re-run and on dispose", () => {
	const trigger = signal(0);
	const log: string[] = [];

	const stop = effect(() => {
		const current = trigger();
		log.push(`run:${current}`);
		cleanup(() => log.push(`cleanup-a:${current}`));
		cleanup(() => log.push(`cleanup-b:${current}`));
		return () => log.push(`return:${current}`);
	});

	trigger.set(1);
	stop();

	assert.deepEqual(log, [
		"run:0",
		"return:0",
		"cleanup-b:0",
		"cleanup-a:0",
		"run:1",
		"return:1",
		"cleanup-b:1",
		"cleanup-a:1",
	]);
});

test("createScope disposes nested effects and cleanups on teardown", () => {
	const count = signal(0);
	const log: string[] = [];
	let disposeScope!: () => void;

	createScope((dispose) => {
		disposeScope = dispose;
		cleanup(() => log.push("scope-cleanup"));
		effect(() => {
			const n = count();
			log.push(`effect:${n}`);
			cleanup(() => log.push(`effect-cleanup:${n}`));
		});
	});

	count.set(1);
	disposeScope();
	count.set(2);

	assert.deepEqual(log, [
		"effect:0",
		"effect-cleanup:0",
		"effect:1",
		"effect-cleanup:1",
		"scope-cleanup",
	]);
});

test("context resolves default, nested providers, and preserves values inside effects", () => {
	const ThemeCtx = context("light");
	assert.equal(ThemeCtx(), "light");

	const observed: string[] = [];
	const tick = signal(0);
	let disposeRoot!: () => void;

	createScope((dispose) => {
		disposeRoot = dispose;
		ThemeCtx.provide("dark", () => {
			assert.equal(ThemeCtx(), "dark");
			effect(() => {
				tick();
				observed.push(ThemeCtx());
			});
			ThemeCtx.provide("high-contrast", () => {
				assert.equal(ThemeCtx(), "high-contrast");
			});
			assert.equal(ThemeCtx(), "dark");
		});
		assert.equal(ThemeCtx(), "light");
	});

	tick.set(1);
	disposeRoot();

	assert.deepEqual(observed, ["dark", "dark"]);
});

test("lifecycle reacts to foreground/background transitions", () => {
	__setLifecycleForTesting("active");
	const states: string[] = [];
	const stop = effect(() => {
		states.push(lifecycle());
	});

	__setLifecycleForTesting("background");
	__setLifecycleForTesting("active");
	stop();

	assert.deepEqual(states, ["active", "background", "active"]);
});

test("platform, locale, and Storage provide browser-compatible reactive defaults", async () => {
	assert.equal(platform.os, "web");
	assert.equal(platform.desktop, false);

	const prevLocale = locale();
	const locales: string[] = [];
	const stop = effect(() => {
		locales.push(locale());
	});
	setLocale("zh-CN");
	assert.equal(locale(), "zh-CN");
	assert.deepEqual(locales, [prevLocale, "zh-CN"]);
	setLocale(prevLocale);
	stop();

	await Storage.setItem("pilo.test.key", "value-1");
	assert.equal(await Storage.getItem("pilo.test.key"), "value-1");
	await Storage.removeItem("pilo.test.key");
	assert.equal(await Storage.getItem("pilo.test.key"), null);
});

test("app/state/i18n works over @pilo-reactive and useSignal re-renders React components", async () => {
	const dom = new JSDOM(
		"<!doctype html><html><body><div id='root'></div></body></html>",
	);
	const prevWindow = globalThis.window;
	const prevDocument = globalThis.document;
	const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
		.IS_REACT_ACT_ENVIRONMENT;

	Object.assign(globalThis, {
		window: dom.window,
		document: dom.window.document,
		IS_REACT_ACT_ENVIRONMENT: true,
	});

	try {
		initializeI18n("en-US");
		const count = signal(1);
		const doubled = computed(() => count() * 2);
		let renders = 0;

		function Counter() {
			renders += 1;
			const value = useSignal(doubled);
			const label = useSignal(() => t("common.retry"));
			return React.createElement("div", null, `${label}:${value}`);
		}

		const container = dom.window.document.getElementById("root")!;
		const root = createRoot(container);

		await act(async () => {
			root.render(React.createElement(Counter));
		});
		assert.equal(container.textContent, "Retry:2");
		const rendersAfterMount = renders;

		await act(async () => {
			count.set(4);
		});
		assert.equal(container.textContent, "Retry:8");
		assert.equal(renders, rendersAfterMount + 1);

		await act(async () => {
			setAppLocale("zh-CN");
		});
		assert.equal(container.textContent, "重试:8");

		await act(async () => {
			root.unmount();
		});
		setAppLocale("en-US");
	} finally {
		Object.assign(globalThis, {
			window: prevWindow,
			document: prevDocument,
			IS_REACT_ACT_ENVIRONMENT: prevAct,
		});
		dom.window.close();
	}
});

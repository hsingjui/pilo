import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { initializeI18n } from "../../app/state/i18n.ts";
import { RemoteAuthRequiredView } from "../../web/src/remote/RemoteAuthRequiredView.tsx";

async function withDom(
	locale: "zh-CN" | "en-US",
	fn: (env: {
		container: HTMLElement;
		root: ReturnType<typeof createRoot>;
	}) => Promise<void>,
): Promise<void> {
	const dom = new JSDOM(
		"<!doctype html><html><body><div id='root'></div></body></html>",
		{ url: "https://mac.local/" },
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

	initializeI18n(locale);
	const container = dom.window.document.getElementById("root")!;
	const root = createRoot(container);

	try {
		await fn({ container, root });
	} finally {
		await act(async () => {
			root.unmount();
		});
		Object.assign(globalThis, {
			window: prevWindow,
			document: prevDocument,
			IS_REACT_ACT_ENVIRONMENT: prevAct,
		});
		dom.window.close();
	}
}

test("RemoteAuthRequiredView renders pairing steps without manual token inputs or dead buttons and reacts to expired prop", async () => {
	await withDom("zh-CN", async ({ container, root }) => {
		await act(async () => {
			root.render(
				React.createElement(RemoteAuthRequiredView, { expired: false }),
			);
		});

		assert.equal(container.querySelectorAll("input").length, 0);
		assert.equal(container.querySelectorAll("button").length, 0);
		assert.equal(container.querySelector("h1")?.textContent, "连接此设备");
		assert.equal(container.querySelectorAll("ol li").length, 2);

		await act(async () => {
			root.render(
				React.createElement(RemoteAuthRequiredView, { expired: true }),
			);
		});

		assert.equal(container.querySelector("h1")?.textContent, "设备认证已过期");
		assert.match(container.textContent ?? "", /重新从电脑端 Pilo 配对/);
	});
});

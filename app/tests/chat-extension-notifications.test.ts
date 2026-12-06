import { expect, open, test } from "nsh/test";

test("respects showPluginNotifications toggle, isolates per session, and renders above composer", async () => {
	const app = await open("./chat-extension-notifications-fixture.tsx", {
		platform: "macos",
		width: 640,
		height: 480,
	});

	// Off by default: notifications are dropped and nothing renders.
	await app.press("id:fixture-emit-error");
	expect(app.shows("id:chat-extension-notifications")).toBe(false);

	// Enable setting: new notifications appear above the composer.
	await app.press("id:fixture-enable-notifications");
	expect(app.shows("id:chat-extension-notifications")).toBe(false);

	await app.press("id:fixture-emit-error");
	await app.waitFor("id:chat-extension-notifications");
	expect(app.shows("text:Plugin crashed")).toBe(true);
	expect(app.shows("text:Plugin notifications")).toBe(false);

	// Auto-title failure stays out of the plugin notification card.
	await app.press("id:fixture-emit-auto-title");
	expect(app.shows("text:Auto title failed")).toBe(false);

	// Second notification shows header with count.
	await app.press("id:fixture-emit-info");
	await app.waitFor("text:Plugin indexed workspace");
	expect(app.shows("text:Plugin notifications")).toBe(true);
	expect(app.shows("id:chat-extension-notifications >> text:2")).toBe(true);

	// Switching to another session hides session A's notifications.
	await app.press("id:fixture-switch-session-b");
	await app.waitFor("id:chat-extension-notifications", { state: "gone" });

	await app.press("id:fixture-switch-session-a");
	await app.waitFor("id:chat-extension-notifications");
	expect(app.shows("text:Plugin crashed")).toBe(true);

	// Dismissing one notification leaves the remaining one without a multi-item header.
	await app.press("id:chat-extension-notification-dismiss >> nth=0");
	await app.waitFor("text:Plugin crashed", { state: "gone" });
	expect(app.shows("text:Plugin indexed workspace")).toBe(true);
	expect(app.shows("text:Plugin notifications")).toBe(false);

	// Turning the switch off clears existing notifications; re-enabling does not resurrect them.
	await app.press("id:fixture-disable-notifications");
	await app.waitFor("id:chat-extension-notifications", { state: "gone" });

	await app.press("id:fixture-enable-notifications");
	expect(app.shows("id:chat-extension-notifications")).toBe(false);
});

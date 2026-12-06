import { effect, mount, signal, Text, untracked, View } from "nsh";

import { AUTO_TITLE_FAILED_NOTIFICATION_ID } from "@shared/chat/extension-notifications";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import { ChatExtensionNotifications } from "../chat/chat-extension-notifications";
import { ChatExtensionUi } from "../chat/chat-extension-ui";
import { ComposerStore, type ComposerClient } from "../composer/composer-store";
import { AppToasts } from "../shell/app-toasts";
import { initializeI18n } from "../shell/i18n";
import { createAppState } from "../state/app-state";
import { Button } from "../ui/button";
import { scriptedClient } from "./scripted-app-client";

initializeI18n("en-US");

const showPluginNotifications = signal(false);
const activeSessionKey = signal<string | null>("session-a");

const { client: runtime } = scriptedClient();
const client: ComposerClient = {
	startChat: runtime.startChat,
	chatState: runtime.chatState,
	sendChatCommand: runtime.sendChatCommand,
	connectEvents: runtime.connectEvents,
	searchProjectFiles: async () => [],
	uploadChatFile: async (_p, name) => `/attachments/${name}`,
	removeChatFile: async () => {},
};

const toasts = new AppToasts();
const extensionUi = new ChatExtensionUi(client, toasts, {
	showPluginNotifications: () => showPluginNotifications(),
});
const composer = new ComposerStore({
	client,
	app: () => createAppState(),
	extensionUi,
});
composer.setTarget({ sessionKey: "session-a", projectId: "p1" });

effect(() => {
	if (!showPluginNotifications()) {
		untracked(() => extensionUi.clearNotifications());
	}
});

let seq = 1;
function emitNotify(
	overrides: Partial<
		Extract<PiloClientEvent, { type: "extension_ui_request" }>
	>,
) {
	extensionUi.receive(
		{
			type: "extension_ui_request",
			sequence: ++seq,
			sessionKey: "session-a",
			projectId: "p1",
			generation: 1,
			id: `notify-${seq}`,
			method: "notify",
			title: null,
			message: "Default message",
			options: [],
			placeholder: null,
			prefill: null,
			timeout: null,
			notifyType: "info",
			statusKey: null,
			statusText: null,
			widgetKey: null,
			widgetLines: null,
			widgetPlacement: null,
			text: null,
			...overrides,
		},
		composer,
	);
}

mount(() => (
	<View class="flex-1 justify-end gap-2 bg-background p-4">
		<View class="flex-row flex-wrap gap-2">
			<Button
				testID="fixture-enable-notifications"
				size="sm"
				onPress={() => showPluginNotifications.set(true)}
			>
				<Text>Enable</Text>
			</Button>
			<Button
				testID="fixture-disable-notifications"
				size="sm"
				onPress={() => showPluginNotifications.set(false)}
			>
				<Text>Disable</Text>
			</Button>
			<Button
				testID="fixture-emit-info"
				size="sm"
				onPress={() =>
					emitNotify({
						notifyType: "info",
						message: "Plugin indexed workspace",
					})
				}
			>
				<Text>Emit Info</Text>
			</Button>
			<Button
				testID="fixture-emit-error"
				size="sm"
				onPress={() =>
					emitNotify({
						notifyType: "error",
						message: "Plugin crashed",
					})
				}
			>
				<Text>Emit Error</Text>
			</Button>
			<Button
				testID="fixture-emit-auto-title"
				size="sm"
				onPress={() =>
					emitNotify({
						id: AUTO_TITLE_FAILED_NOTIFICATION_ID,
						notifyType: "error",
						message: "Auto title failed",
					})
				}
			>
				<Text>Emit Auto Title</Text>
			</Button>
			<Button
				testID="fixture-switch-session-b"
				size="sm"
				onPress={() => activeSessionKey.set("session-b")}
			>
				<Text>Session B</Text>
			</Button>
			<Button
				testID="fixture-switch-session-a"
				size="sm"
				onPress={() => activeSessionKey.set("session-a")}
			>
				<Text>Session A</Text>
			</Button>
		</View>

		<ChatExtensionNotifications
			ui={extensionUi}
			sessionKey={activeSessionKey}
		/>
		<View
			testID="fixture-composer-box"
			class="rounded-xl border border-border p-3"
		>
			<Text>Composer</Text>
		</View>
	</View>
));

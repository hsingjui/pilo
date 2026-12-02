import { cleanup, computed, effect, lifecycle, signal, untracked } from "nsh";

import type { HostEventStream } from "@shared/api/host-transport";
import type { PiAgentState } from "@shared/api/pi-runtime-types";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import {
	createNextPromptSessionCache,
	type NextPromptSessionOptions,
} from "@shared/chat/next-prompt-session-cache";
import type { NextPromptSettings } from "@shared/next-prompt";
import { promptEnhancementModel } from "@shared/prompt-enhancement";
import type { PromptEnhancementSettings } from "@shared/prompt-enhancement-types";
import { requestPiRpc } from "../client/chat-rpc";
import type { HostClient } from "@shared/api/host-client";
import type { AppStore } from "../state/app-store";

export type ComposerAssistanceClient = Pick<
	HostClient,
	| "loadNextPromptSettings"
	| "requestNextPrompt"
	| "loadPromptEnhancementSettings"
	| "enhancePrompt"
	| "sendChatCommand"
	| "connectEvents"
>;

type Options = Omit<NextPromptSessionOptions, "client" | "getSessionState"> & {
	projectId: string | null;
};

/** Binds the Host's event stream and editor signals to the session cache. */
export function createComposerAssistance(
	client: ComposerAssistanceClient,
	store: AppStore,
	options: () => Options,
	remoteStream?: Pick<HostEventStream, "onHello">,
) {
	const cache = createNextPromptSessionCache();
	const connectionId = computed(() => options().connectionId);
	const connected = computed(() => options().connected !== false);
	const nextSettings = signal<NextPromptSettings | null>(null);
	const enhancement = signal<PromptEnhancementSettings | null>(null);
	const revision = signal(0);
	const acceptNext = (settings: NextPromptSettings) => {
		if (settings.connectionId !== connectionId()) return;
		nextSettings.update((current) =>
			current?.connectionId === settings.connectionId &&
			current.updatedAtMs >= settings.updatedAtMs
				? current
				: settings,
		);
	};
	const acceptEnhancement = (settings: PromptEnhancementSettings) => {
		if (settings.connectionId !== connectionId()) return;
		enhancement.update((current) =>
			current?.connectionId === settings.connectionId &&
			current.updatedAtMs >= settings.updatedAtMs
				? current
				: settings,
		);
	};

	let settingsRead = 0;
	const refreshSettings = () => {
		const id = connectionId();
		const read = ++settingsRead;
		if (!id || !connected()) return;
		void client
			.loadNextPromptSettings(id)
			.then((settings) => {
				if (read === settingsRead) acceptNext(settings);
			})
			.catch(() => {});
		void client
			.loadPromptEnhancementSettings(id)
			.then((settings) => {
				if (read === settingsRead) acceptEnhancement(settings);
			})
			.catch(() => {});
	};
	const selection = () => ({
		...options(),
		client,
		getSessionState: (sessionKey: string) =>
			requestPiRpc<PiAgentState>(client, sessionKey, { type: "get_state" }),
	});
	const update = () => {
		const selected = selection();
		const settings = nextSettings();
		cache.update(
			selected,
			settings?.connectionId === selected.connectionId ? settings : null,
			false,
		);
	};
	const result = computed(() => {
		revision();
		return cache.getResult(selection());
	});
	const unsubscribeCache = cache.subscribe(() =>
		revision.set(cache.getSnapshot()),
	);
	const resync = () => {
		cache.invalidate("transport_resync");
		refreshSettings();
	};
	const handleEvent = (event: PiloClientEvent, live = true) => {
		if (event.type === "next_prompt_settings_changed")
			acceptNext(event.settings);
		if (event.type === "prompt_enhancement_settings_changed")
			acceptEnhancement(event.settings);
		if (
			live &&
			event.type === "assistant_message_end" &&
			event.sessionKey === options().sessionKey
		)
			update();
		cache.handleEvent(event, live);
	};
	// The Web socket replays events newer than its cursor, but only events after
	// the hello snapshot may trigger predictions.
	let liveSequence = 0;
	const unsubscribeHello = remoteStream?.onHello?.((hello) => {
		liveSequence = hello.latestSequence;
	});
	const unsubscribeEvents = remoteStream
		? store.subscribeEventMessages((message) => {
				if (!message || message.type === "resyncRequired") {
					if (message && !message.replayPending)
						liveSequence = Math.max(liveSequence, message.latestSequence);
					resync();
				} else if (message.type === "events") {
					for (const event of message.events) {
						const live = event.sequence > liveSequence;
						if (live) liveSequence = event.sequence;
						handleEvent(event, live && connected());
					}
				}
			})
		: store.subscribeLiveEvents((event) => {
				if (event) handleEvent(event);
				else resync();
			});
	if (remoteStream) {
		effect(() => cache.setTransport(client, undefined, connected()));
		let previousLifecycle = untracked(lifecycle);
		effect(() => {
			const current = lifecycle();
			if (current === "active" && previousLifecycle !== current)
				untracked(refreshSettings);
			previousLifecycle = current;
		});
	}
	effect(refreshSettings);
	effect(update);
	cleanup(() => {
		settingsRead++;
		unsubscribeHello?.();
		unsubscribeEvents();
		unsubscribeCache();
		cache.clear("view_unmounted");
	});
	return {
		result,
		dismiss: () => cache.dismiss(options().sessionKey),
		refreshSettings: () => untracked(refreshSettings),
		canEnhance: () => {
			const settings = enhancement();
			return (
				settings?.enabled === true && settings.connectionId === connectionId()
			);
		},
		enhance: (draft: string) => {
			const { projectId, model } = options();
			return projectId
				? client.enhancePrompt(projectId, draft, promptEnhancementModel(model))
				: Promise.resolve("");
		},
	};
}

export type ComposerAssistance = ReturnType<typeof createComposerAssistance>;

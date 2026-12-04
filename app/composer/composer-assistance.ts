import { cleanup, computed, effect, lifecycle, signal, untracked } from "nsh";

import type { HostEventStream } from "@shared/api/host-transport";
import type { PiAgentState } from "@shared/api/pi-runtime-types";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import {
	createNextPromptSessionCache,
	type NextPromptSessionOptions,
} from "@shared/chat/next-prompt-session-cache";
import type { NextPromptSettings } from "@shared/next-prompt";
import type { SavedNextPrompt } from "@shared/next-prompt-types";
import { promptEnhancementModel } from "@shared/prompt-enhancement";
import type { PromptEnhancementSettings } from "@shared/prompt-enhancement-types";
import { requestPiRpc } from "../client/chat-rpc";
import type { HostClient } from "@shared/api/host-client";
import { isTemporarySessionKey } from "../state/app-state";
import type { AppStore } from "../state/app-store";

export type ComposerAssistanceClient = Pick<
	HostClient,
	| "loadNextPromptSettings"
	| "requestNextPrompt"
	| "loadPromptEnhancementSettings"
	| "enhancePrompt"
	| "sendChatCommand"
	| "connectEvents"
> &
	Partial<Pick<HostClient, "call" | "hasMethod">>;

type Options = Omit<NextPromptSessionOptions, "client" | "getSessionState"> & {
	projectId: string | null;
};

/** Reads saved suggestions from the Host, with an in-memory fallback for old Hosts and temporary chats. */
export function createComposerAssistance(
	client: ComposerAssistanceClient,
	store: AppStore,
	options: () => Options,
	remoteStream?: Pick<HostEventStream, "onHello">,
) {
	const cache = createNextPromptSessionCache();
	const connectionId = computed(() => options().connectionId);
	const connected = computed(() => options().connected !== false);
	const supportsSaved = signal(false);
	const readCapabilities = () => {
		supportsSaved.set(
			!!client.call &&
				client.hasMethod?.("nextPrompt.get") === true &&
				client.hasMethod?.("nextPrompt.dismiss") === true,
		);
	};
	readCapabilities();
	const usesSaved = (sessionKey: string | null | undefined) =>
		supportsSaved() && !!sessionKey && !isTemporarySessionKey(sessionKey);
	const savedTarget = computed(
		() => {
			const { projectId, sessionId, sessionKey } = options();
			return projectId && sessionId && usesSaved(sessionKey)
				? { projectId, sessionId }
				: null;
		},
		{
			equals: (a, b) =>
				a?.projectId === b?.projectId && a?.sessionId === b?.sessionId,
		},
	);
	const saved = signal<{
		projectId: string;
		sessionId: string;
		value: SavedNextPrompt | null;
	} | null>(null);
	const savedRefresh = signal(0);
	const refreshSaved = () => savedRefresh.update((value) => value + 1);
	let savedReads = 0;
	effect(() => {
		const id = ++savedReads;
		const target = savedTarget();
		savedRefresh();
		if (!target || !connected()) {
			saved.set(null);
			return;
		}
		void client.call?.("nextPrompt.get", target).then(
			(value) => {
				if (savedReads === id) saved.set({ ...target, value });
			},
			() => {
				if (savedReads === id) saved.set(null);
			},
		);
	});
	const savedResult = () => {
		const target = savedTarget();
		const value = saved();
		return target &&
			value?.projectId === target.projectId &&
			value.sessionId === target.sessionId
			? value.value
			: null;
	};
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
		if (usesSaved(selected.sessionKey)) return;
		const settings = nextSettings();
		cache.update(
			selected,
			settings?.connectionId === selected.connectionId ? settings : null,
			false,
		);
	};
	const result = computed(() => {
		const selected = selection();
		if (usesSaved(selected.sessionKey)) {
			return connected() &&
				selected.active &&
				!selected.loading &&
				!selected.busy &&
				!selected.blocked &&
				!selected.draft &&
				!selected.hasAttachments
				? savedResult()
				: null;
		}
		revision();
		return cache.getResult(selected);
	});
	const unsubscribeCache = cache.subscribe(() =>
		revision.set(cache.getSnapshot()),
	);
	const resync = () => {
		cache.invalidate("transport_resync");
		refreshSettings();
		refreshSaved();
	};
	const handleEvent = (event: PiloClientEvent, live = true) => {
		if (event.type === "next_prompt_settings_changed") {
			acceptNext(event.settings);
			if (event.settings.connectionId === connectionId()) refreshSaved();
		}
		if (event.type === "prompt_enhancement_settings_changed")
			acceptEnhancement(event.settings);
		if (
			event.type === "extension_ui_request" &&
			event.method === "setWidget" &&
			event.widgetKey === "pilo.next-prompt.changed.v1"
		) {
			const target = savedTarget();
			if (
				target &&
				target.projectId === event.projectId &&
				target.sessionId === event.id
			)
				refreshSaved();
			return;
		}
		if (usesSaved(event.sessionKey)) return;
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
		readCapabilities();
		refreshSaved();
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
			if (current === "active" && previousLifecycle !== current) {
				untracked(refreshSettings);
				refreshSaved();
			}
			previousLifecycle = current;
		});
	}
	effect(refreshSettings);
	effect(update);
	cleanup(() => {
		settingsRead++;
		savedReads++;
		unsubscribeHello?.();
		unsubscribeEvents();
		unsubscribeCache();
		cache.clear("view_unmounted");
	});
	return {
		result,
		dismiss: () => {
			const { sessionKey } = options();
			if (!usesSaved(sessionKey)) {
				cache.dismiss(sessionKey);
				return;
			}
			const target = savedTarget();
			const suggestion = savedResult();
			if (!target || !suggestion) return;
			savedReads++;
			saved.set(null);
			void client
				.call?.("nextPrompt.dismiss", {
					...target,
					requestId: suggestion.requestId,
				})
				.then(refreshSaved, refreshSaved);
		},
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

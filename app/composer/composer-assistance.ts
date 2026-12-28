import {
	cleanup,
	computed,
	effect,
	lifecycle,
	signal,
	untracked,
} from "@pilo-reactive";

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
import { isExternalTurnOpen, isTemporarySessionKey } from "../state/app-state";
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
	remoteStream?: Pick<HostEventStream, "onHello" | "onConnectionState">,
) {
	const cache = createNextPromptSessionCache();
	const connectionId = computed(() => options().connectionId);
	const streamConnected = signal(!remoteStream?.onConnectionState);
	const connected = computed(
		() => streamConnected() && options().connected !== false,
	);
	const supportsSaved = signal(
		!remoteStream &&
			!!client.call &&
			client.hasMethod?.("nextPrompt.get") === true &&
			client.hasMethod?.("nextPrompt.dismiss") === true,
	);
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
	type SavedEntry = {
		projectId: string;
		sessionId: string;
		value: SavedNextPrompt | null;
	};
	const sameSavedValue = (
		a: SavedNextPrompt | null,
		b: SavedNextPrompt | null,
	) =>
		a === b ||
		(!!a &&
			!!b &&
			a.requestId === b.requestId &&
			a.text === b.text &&
			a.unavailable === b.unavailable);
	const saved = signal<SavedEntry | null>(null, {
		equals: (a, b) =>
			a === b ||
			(!!a &&
				!!b &&
				a.projectId === b.projectId &&
				a.sessionId === b.sessionId &&
				sameSavedValue(a.value, b.value)),
	});
	const savedRefresh = signal(0);
	const refreshSaved = () => savedRefresh.update((value) => value + 1);
	const indexedSession = computed(() => {
		const target = savedTarget();
		return (
			target &&
			store
				.state()
				.sessionIndexes[target.projectId]?.sessions.find(
					(entry) => entry.piSessionId === target.sessionId,
				)
		);
	});
	const indexedFingerprint = computed(() => {
		const entry = indexedSession();
		return entry ? `${entry.fileSize}:${entry.fileMtimeNs}` : null;
	});
	const external = computed(() => {
		const target = savedTarget();
		return (
			!!target &&
			isExternalTurnOpen(
				store.state(),
				target.projectId,
				indexedSession()?.sessionPath,
			)
		);
	});
	let savedReads = 0;
	const invalidateSaved = () => {
		savedReads++;
		saved.set(null);
	};
	effect(() => {
		const id = ++savedReads;
		const target = savedTarget();
		savedRefresh();
		indexedFingerprint();
		if (external() || !target || !connected()) {
			untracked(() => {
				if (saved() !== null) saved.set(null);
			});
			return;
		}
		untracked(() => {
			const current = saved();
			if (
				current &&
				(current.projectId !== target.projectId ||
					current.sessionId !== target.sessionId)
			) {
				saved.set(null);
			}
		});
		const read = (retry: boolean) => {
			if (savedReads !== id) return;
			void client.call?.("nextPrompt.get", target).then(
				(value) => {
					if (savedReads === id) saved.set({ ...target, value });
				},
				() => {
					if (savedReads !== id) return;
					if (retry) setTimeout(() => read(false), 1000);
					else saved.set(null);
				},
			);
		};
		read(true);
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
		untracked(() =>
			cache.update(
				selected,
				settings?.connectionId === selected.connectionId ? settings : null,
				false,
			),
		);
	};
	const result = computed(() => {
		const selected = selection();
		if (usesSaved(selected.sessionKey)) {
			return connected() &&
				!external() &&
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
			if (event.settings.connectionId === connectionId()) {
				if (!event.settings.enabled) invalidateSaved();
				refreshSaved();
			}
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
		if (usesSaved(event.sessionKey)) {
			if (event.sessionKey === options().sessionKey) {
				if (
					event.type === "compaction_start" ||
					event.type === "user_message_start"
				)
					invalidateSaved();
				if (event.type === "compaction_end" || event.type === "pi_reattached") {
					invalidateSaved();
					refreshSaved();
				}
			}
			return;
		}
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
		const methods = hello.capabilities?.methods;
		supportsSaved.set(
			!!client.call &&
				methods?.includes("nextPrompt.get") === true &&
				methods.includes("nextPrompt.dismiss"),
		);
		refreshSaved();
	});
	const unsubscribeStatus = remoteStream?.onConnectionState?.((state) => {
		streamConnected.set(state === "connected");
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
		effect(() => {
			const online = connected();
			untracked(() => cache.setTransport(client, undefined, online));
		});
		let previousLifecycle = untracked(lifecycle);
		effect(() => {
			const current = lifecycle();
			if (current === "active" && previousLifecycle !== current) {
				untracked(() => {
					refreshSettings();
					refreshSaved();
				});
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
		unsubscribeStatus?.();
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
			const refreshDismissedTarget = () => {
				const current = savedTarget();
				if (
					current?.projectId === target.projectId &&
					current.sessionId === target.sessionId
				)
					refreshSaved();
			};
			void client
				.call?.("nextPrompt.dismiss", {
					...target,
					requestId: suggestion.requestId,
				})
				.then(refreshDismissedTarget, refreshDismissedTarget);
		},
		refresh: () => {
			untracked(refreshSettings);
			refreshSaved();
		},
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

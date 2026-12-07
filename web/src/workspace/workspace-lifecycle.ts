import type { HostClient } from "@shared/api/host-client";

import { t } from "../../../app/state/i18n";
import {
	endLeftTemporaryChats,
	followOpenSession,
	followRunConfig,
} from "../../../app/state/open-chat";
import { followOpenSessionRead } from "../../../app/state/read-open-session";
import type { AppStore } from "../../../app/state/app-store";
import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import type { ModelCatalogStore } from "../../../app/state/model-catalog";
import { createScope, effect, lifecycle, untracked } from "../reactive";
import type { WebAppToasts } from "../shell/toasts";
import { selectDefaultWebProject } from "./default-project";

/**
 * Connects the React WebUI stores to the shared session/run-config lifecycle
 * and ensures an idle ready workspace opens a draft chat on the active project
 * so model catalog, default model, and context usage resolve immediately.
 */
export function attachWebWorkspaceLifecycle(deps: {
	store: AppStore;
	chat: ChatTranscriptStore;
	catalog: ModelCatalogStore;
	runConfig: ChatRunConfigStore;
	transcripts?: { watch: (sessions: readonly string[]) => void };
	client?: Pick<HostClient, "stopChat">;
	toasts?: WebAppToasts;
	initialProjectId?: () => string | null;
	onActiveProjectChange?: (projectId: string) => void;
	isConnected?: () => boolean;
}): () => void {
	const {
		store,
		chat,
		catalog,
		runConfig,
		transcripts,
		client,
		toasts,
		initialProjectId,
		onActiveProjectChange,
		isConnected,
	} = deps;
	let disposeScope = () => {};
	let restoredInitialProject = false;
	createScope((stop) => {
		disposeScope = stop;
		if (transcripts) {
			effect(() => transcripts.watch(chat.watchedSessions()));
		}
		let previousLifecycle = untracked(lifecycle);
		effect(() => {
			const next = lifecycle();
			const resumed = previousLifecycle === "background" && next === "active";
			previousLifecycle = next;
			if (!resumed) return;
			untracked(() => {
				if (isConnected?.() ?? true) {
					void chat.resync();
				}
			});
		});
		followOpenSession(store, chat);
		followOpenSessionRead(store);
		followRunConfig(store, runConfig, catalog, chat);
		if (client) {
			endLeftTemporaryChats(
				store,
				chat,
				(sessionKey, reason) => client.stopChat(sessionKey, reason),
				toasts
					? {
							onLeaving: ({ graceMs, restore, onDismiss }) => {
								const toastId = toasts.show({
									variant: "info",
									title: t("app.temporaryChatLeaving"),
									countdown: (count) =>
										t("app.temporaryChatClearingIn", { count }),
									timeout: graceMs,
									onDismiss,
									action: {
										label: t("app.returnToTemporaryChat"),
										onPress: restore,
									},
								});
								return () => {
									if (toastId) toasts.dismiss(toastId);
								};
							},
						}
					: undefined,
			);
		}
		effect(() => {
			const projectId = store.state().navigation.projectId;
			if (projectId && onActiveProjectChange) {
				untracked(() => onActiveProjectChange(projectId));
			}
		});
		effect(() => {
			const state = store.state();
			if (state.status.type !== "ready" || state.navigation.session) return;
			const preferredId = !restoredInitialProject
				? (initialProjectId?.() ?? null)
				: null;
			const project =
				(preferredId
					? state.projects.find(({ id }) => id === preferredId)
					: null) ??
				(state.navigation.projectId
					? state.projects.find(({ id }) => id === state.navigation.projectId)
					: null) ??
				selectDefaultWebProject(state.projects);
			restoredInitialProject = true;
			if (project) {
				untracked(() => {
					void store.selectProject(project.id, { focusComposer: false });
				});
			}
		});
	});
	return disposeScope;
}

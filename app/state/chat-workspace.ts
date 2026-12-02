import type { HostClient } from "@shared/api/host-client";
import { userErrorMessage } from "@shared/app-error";
import type { ChatExtensionUi } from "../chat/chat-extension-prompt";
import { ComposerStore } from "../composer/composer-store";
import type { ComposerQueue } from "../composer/composer-store";
import type { ComposerDraftTextStorage } from "../composer/composer-drafts";
import { AppToasts } from "../shell/app-toasts";
import type { DesktopShell } from "../shell/desktop-shell";
import { t } from "../shell/i18n";
import type { AppStore } from "./app-store";
import type { ChatRunConfigStore } from "./chat-run-config";
import type { ChatTranscriptStore } from "./chat-transcript-store";
import type { ModelCatalogStore } from "./model-catalog";

/**
 * The composer a chat workspace shows, wired the same way on desktop and
 * Remote WebUI: drafts and toasts go through the app store, `/new` returns
 * to the project, and `/compact` refreshes the run config.
 */
export function createWorkspaceComposer(deps: {
	client: HostClient;
	hostId: string;
	shell?: Pick<DesktopShell, "readLocalFile">;
	store: AppStore;
	chat: ChatTranscriptStore;
	catalog: ModelCatalogStore;
	runConfig: ChatRunConfigStore;
	queue?: ComposerQueue;
	toasts: AppToasts;
	draftTextStorage?: ComposerDraftTextStorage;
	extensionUi?: ChatExtensionUi;
	/** Extra per-shell new-chat handling; the active project is selected after it. */
	onNewChat?: (projectId: string | null | undefined) => void;
}): ComposerStore {
	const { client, store, chat, catalog, runConfig } = deps;
	const composer = new ComposerStore({
		client,
		shell: deps.shell,
		hostId: deps.hostId,
		app: store.state,
		draftTextStorage: deps.draftTextStorage,
		queue: deps.queue,
		extensionUi: deps.extensionUi,
		catalog,
		activeModel: () => runConfig.state()?.model ?? null,
		beforeSend: (sessionKey, ensureReady, inBackground) =>
			runConfig.prepareToSend(sessionKey, ensureReady, inBackground),
		transcript: chat,
		onPendingDraft: (target, text) => store.setPendingDraft(target, text),
		onUnsentDraft: (target, text) => store.setUnsentDraft(target, text),
		onSendIssue: (target, change) => store.updateSendIssue(target, change),
		onPromptStarted: (target, text) => store.confirmDraft(target, text),
		onNewChat: () => {
			const projectId =
				composer.target()?.projectId ?? store.state().navigation.projectId;
			deps.onNewChat?.(projectId);
			if (projectId) store.selectProject(projectId);
		},
		onCompacted: () => {
			void runConfig.refresh();
		},
		onNotice: (notice) => deps.toasts.show(notice),
	});
	store.subscribeLiveEvents((event) => {
		if (
			event?.type !== "extension_ui_request" ||
			event.method !== "notify" ||
			event.id !== "pilo-auto-title-failed" ||
			composer.target()?.sessionKey !== event.sessionKey
		) {
			return;
		}
		deps.toasts.show({
			variant: "error",
			title: `${t("settings.automaticNamingFailed")}: ${userErrorMessage(event.message)}`,
		});
	});
	return composer;
}

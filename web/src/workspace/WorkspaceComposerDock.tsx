import type { ChatQueueEntry } from "@shared/api/host-methods";
import type { HostClient } from "@shared/api/host-client";
import type { HostTransportConnectionState } from "@shared/api/host-transport";
import type { CacheKeepAliveStatus } from "@shared/cache-keep-alive";
import { userErrorMessage } from "@shared/app-error";
import type { SessionMention } from "@shared/chat/session-mentions";

import { t } from "../../../app/state/i18n";
import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import type { ModelCatalogStore } from "../../../app/state/model-catalog";
import { CacheKeepAliveNotice } from "../chat/CacheKeepAliveNotice";
import { ChatTodoCapsule } from "../chat/ChatTodoCapsule";
import { ExtensionNotificationsPanel } from "../chat/ExtensionNotificationsPanel";
import { ExtensionUiDialog } from "../chat/ExtensionUiDialog";
import { PendingQueuePanel } from "../chat/PendingQueuePanel";
import {
	type ComposerSessionOption,
	WorkspaceComposer,
} from "../composer/WorkspaceComposer";
import type { WebComposerController } from "../composer/web-composer-controller";
import type { HostChatQueueStore } from "../remote/host-chat-queue";
import type { WebExtensionUiStore } from "../remote/web-extension-ui";
import type { WebAppToasts } from "../shell/toasts";
import { WorkspaceConnectionBanner } from "./WorkspaceConnectionBanner";
import {
	COMPOSER_DOCK_CLASS,
	COMPOSER_DOCK_INNER_CLASS,
	COMPOSER_DOCK_STYLE,
} from "./layout-classes";
import type { WebRecoveryState } from "./workspace-runtime";

export interface WorkspaceComposerDockProps {
	client: HostClient;
	chat: ChatTranscriptStore;
	composer: WebComposerController;
	runConfig: ChatRunConfigStore;
	catalog: ModelCatalogStore;
	queue: HostChatQueueStore;
	extensionUi: WebExtensionUiStore;
	toasts: WebAppToasts;
	isDesktop: boolean;
	scrollbarGutterWidth: number;
	showConnectionBanner: boolean;
	connState: HostTransportConnectionState;
	recoveryState: WebRecoveryState;
	activeProjectId: string | null;
	activeSessionKey: string | null;
	activeCacheKeepAlive: CacheKeepAliveStatus | null;
	queueEntries: readonly ChatQueueEntry[];
	composerSessionMentions: readonly ComposerSessionOption[];
	composerSessionMentionsMap: ReadonlyMap<string, SessionMention>;
	activeReadOnly: boolean;
	enhanceEnabled: boolean;
	sendShortcut: "enter" | "mod-enter";
	predictionUnavailable: boolean;
	activeCompacting: boolean;
	activePendingCompact: boolean;
	canPreviewFiles: boolean;
	onReconnect: () => void;
	onSignOut: () => void;
	onSwitchToBackgroundSession: (projectId: string, sessionKey: string) => void;
	onCancelPendingCompact: (sessionKey: string) => void;
	onCompactContext: () => Promise<void>;
	onOpenToolFilePath: (path: string) => void;
	onPreviewImage: (image: { url: string; name: string }) => void;
}

export function WorkspaceComposerDock({
	client,
	chat,
	composer,
	runConfig,
	catalog,
	queue,
	extensionUi,
	toasts,
	isDesktop,
	scrollbarGutterWidth,
	showConnectionBanner,
	connState,
	recoveryState,
	activeProjectId,
	activeSessionKey,
	activeCacheKeepAlive,
	queueEntries,
	composerSessionMentions,
	composerSessionMentionsMap,
	activeReadOnly,
	enhanceEnabled,
	sendShortcut,
	predictionUnavailable,
	activeCompacting,
	activePendingCompact,
	canPreviewFiles,
	onReconnect,
	onSignOut,
	onSwitchToBackgroundSession,
	onCancelPendingCompact,
	onCompactContext,
	onOpenToolFilePath,
	onPreviewImage,
}: WorkspaceComposerDockProps) {
	return (
		<div
			data-chat-composer-region=""
			className={COMPOSER_DOCK_CLASS}
			style={{
				...COMPOSER_DOCK_STYLE,
				paddingRight:
					scrollbarGutterWidth > 0 ? scrollbarGutterWidth : undefined,
			}}
		>
			<div className={COMPOSER_DOCK_INNER_CLASS}>
				<div
					data-chat-composer-dock=""
					className="relative mx-auto w-full max-w-[var(--conversation-max-width)]"
				>
					{showConnectionBanner ? (
						<WorkspaceConnectionBanner
							connState={connState}
							recoveryState={recoveryState}
							onReconnect={onReconnect}
							onSignOut={onSignOut}
						/>
					) : null}

					<CacheKeepAliveNotice
						status={activeCacheKeepAlive}
						touch={!isDesktop}
						onPause={
							activeSessionKey
								? () => {
										void client
											.pauseCacheKeepAlive(activeSessionKey)
											.catch((error: unknown) => {
												toasts.show({
													variant: "error",
													title: t("settings.cacheKeepAlivePauseAction"),
													description: userErrorMessage(error),
												});
											});
									}
								: undefined
						}
					/>

					<ExtensionNotificationsPanel
						extensionUi={extensionUi}
						activeSessionKey={activeSessionKey ?? undefined}
					/>

					<ExtensionUiDialog
						extensionUi={extensionUi}
						activeSessionKey={activeSessionKey ?? undefined}
						disabled={connState !== "connected"}
						onSwitchToSession={onSwitchToBackgroundSession}
					/>

					{activeSessionKey ? (
						<PendingQueuePanel
							key={activeSessionKey}
							entries={queueEntries}
							disabled={
								connState !== "connected" || activeReadOnly || activeCompacting
							}
							onResend={(entryId) =>
								void queue.resend(activeSessionKey, entryId)
							}
							onUpdate={(entry, text) =>
								void queue.update(activeSessionKey, entry.id, {
									text,
									...(entry.submission.images
										? { images: entry.submission.images }
										: {}),
								})
							}
							onRecallToComposer={(entry) =>
								void composer.recallQueuedEntry(entry)
							}
							onInterruptAndSend={(entry) =>
								void composer.interruptAndSendQueued(entry)
							}
							onRemove={(entryId) =>
								void queue.remove(activeSessionKey, entryId)
							}
						/>
					) : null}

					<ChatTodoCapsule chat={chat} sessionKey={activeSessionKey} />

					<WorkspaceComposer
						composer={composer}
						runConfig={runConfig}
						catalog={catalog}
						sessionMentions={composerSessionMentions}
						sessionMentionsMap={composerSessionMentionsMap}
						disabled={!activeProjectId}
						readOnly={activeReadOnly}
						enhanceEnabled={enhanceEnabled}
						sendShortcut={sendShortcut}
						predictionUnavailable={predictionUnavailable}
						compacting={activeCompacting}
						pendingCompact={activePendingCompact}
						onCancelPendingCompact={
							activeSessionKey
								? () => onCancelPendingCompact(activeSessionKey)
								: undefined
						}
						onCompactContext={activeSessionKey ? onCompactContext : undefined}
						onOpenFile={canPreviewFiles ? onOpenToolFilePath : undefined}
						onPreviewImage={(src, alt) =>
							onPreviewImage({ url: src, name: alt })
						}
					/>
				</div>
			</div>
		</div>
	);
}

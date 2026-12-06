import type { HostClient } from "@shared/api/host-client";
import type { SessionIndexEntry } from "@shared/api/sessions-types";

import { t } from "../../../app/shell/i18n";
import type { AppState, SessionSelection } from "../../../app/state/app-state";
import type { AppStore } from "../../../app/state/app-store";
import {
	DeleteSessionDialog,
	RenameSessionDialog,
} from "../chat/SessionDialogs";
import type { WebAppToasts } from "../shell/toasts";
import { CommandPalette } from "../sidebar/CommandPalette";

export interface RenameSessionTarget {
	projectId: string;
	sessionPath: string;
	title: string;
}

export interface DeleteSessionTarget {
	projectId: string;
	session: SessionIndexEntry;
}

export interface WorkspaceSessionDialogsProps {
	store: AppStore;
	client: HostClient;
	appState: AppState;
	toasts: WebAppToasts;
	isDesktop: boolean;
	isBusy: boolean;
	activeProjectId: string | null;
	activeSelection: SessionSelection | null;
	searchOpen: boolean;
	renaming: RenameSessionTarget | null;
	deleting: DeleteSessionTarget | null;
	onCloseSearch: () => void;
	onCloseRename: () => void;
	onCloseDelete: () => void;
}

export function WorkspaceSessionDialogs({
	store,
	client,
	appState,
	toasts,
	isDesktop,
	isBusy,
	activeProjectId,
	activeSelection,
	searchOpen,
	renaming,
	deleting,
	onCloseSearch,
	onCloseRename,
	onCloseDelete,
}: WorkspaceSessionDialogsProps) {
	return (
		<>
			<CommandPalette
				open={searchOpen}
				touch={!isDesktop}
				store={store}
				searchSessions={client}
				onClose={onCloseSearch}
			/>

			<RenameSessionDialog
				open={renaming !== null}
				initialTitle={renaming?.title ?? ""}
				onCancel={onCloseRename}
				onConfirm={async (newTitle) => {
					if (!renaming) return;
					try {
						await store.renameSession(
							renaming.projectId,
							renaming.sessionPath,
							newTitle,
						);
						onCloseRename();
					} catch {
						toasts.show({
							variant: "error",
							title: t("chat.renameSessionFailed"),
						});
					}
				}}
			/>

			<DeleteSessionDialog
				open={deleting !== null}
				running={
					deleting !== null &&
					((deleting.projectId === activeProjectId &&
						deleting.session.sessionPath === activeSelection?.sessionPath &&
						isBusy) ||
						Object.values(appState.chatSessions).some(
							(chat) =>
								chat.projectId === deleting.projectId &&
								chat.sessionPath === deleting.session.sessionPath &&
								Boolean(appState.runningSince[chat.sessionKey]),
						))
				}
				sessionTitle={
					deleting?.session.titleOverride ||
					deleting?.session.name ||
					deleting?.session.firstUserMessagePreview ||
					t("common.session")
				}
				onCancel={onCloseDelete}
				onConfirm={async () => {
					if (!deleting) return;
					try {
						await store.deleteSession(
							deleting.projectId,
							deleting.session.sessionPath,
						);
						onCloseDelete();
					} catch {
						toasts.show({
							variant: "error",
							title: t("app.deleteSessionFailed"),
						});
					}
				}}
			/>
		</>
	);
}

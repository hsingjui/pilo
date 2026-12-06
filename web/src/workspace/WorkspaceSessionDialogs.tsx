import type { HostClient } from "@shared/api/host-client";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import { lazy, Suspense, useEffect, useState } from "react";

import { t } from "../../../app/state/i18n";
import type { AppState, SessionSelection } from "../../../app/state/app-state";
import type { AppStore } from "../../../app/state/app-store";
import type { WebAppToasts } from "../shell/toasts";

const CommandPalette = lazy(() =>
	import("../sidebar/CommandPalette").then((mod) => ({
		default: mod.CommandPalette,
	})),
);
const RenameSessionDialog = lazy(() =>
	import("../chat/SessionDialogs").then((mod) => ({
		default: mod.RenameSessionDialog,
	})),
);
const DeleteSessionDialog = lazy(() =>
	import("../chat/SessionDialogs").then((mod) => ({
		default: mod.DeleteSessionDialog,
	})),
);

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
	const [mountedSearch, setMountedSearch] = useState(searchOpen);
	const [mountedRename, setMountedRename] = useState(renaming !== null);
	const [mountedDelete, setMountedDelete] = useState(deleting !== null);

	useEffect(() => {
		if (searchOpen) setMountedSearch(true);
	}, [searchOpen]);

	useEffect(() => {
		if (renaming !== null) setMountedRename(true);
	}, [renaming]);

	useEffect(() => {
		if (deleting !== null) setMountedDelete(true);
	}, [deleting]);

	return (
		<Suspense fallback={null}>
			{mountedSearch || searchOpen ? (
				<CommandPalette
					open={searchOpen}
					touch={!isDesktop}
					store={store}
					searchSessions={client}
					onClose={onCloseSearch}
				/>
			) : null}

			{mountedRename || renaming !== null ? (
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
			) : null}

			{mountedDelete || deleting !== null ? (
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
			) : null}
		</Suspense>
	);
}

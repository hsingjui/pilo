import type { HostClient } from "@shared/api/host-client";
import type { Project } from "@shared/api/projects-types";
import { userErrorMessage } from "@shared/app-error";
import { bytesToBase64 } from "@shared/base64";
import { projectImageForFilePath } from "@shared/chat/chat-markdown-images";
import {
	type ChatFileLink,
	resolveLiteralFileLink,
} from "@shared/chat/chat-markdown-links";
import { MAX_CHAT_IMAGE_BYTES } from "@shared/chat/chat-submission";
import { fileBasename } from "@shared/chat/chat-tool-result";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { useCallback } from "react";

import { t } from "../../../app/shell/i18n";
import type { TerminalStore } from "../../../app/state/terminal-store";
import type { WorkspaceStore } from "../../../app/state/workspace-store";
import type { WebAppToasts } from "../shell/toasts";
import { webFilePreviewKind } from "./file-preview-types";

function decodeFileUrlPath(url: string): string {
	return decodeURIComponent(new URL(url).pathname).replace(
		/^\/([a-z]:\/)/i,
		"$1",
	);
}

export function useWorkspaceFileLinks({
	projects,
	activeWorkspaceProjectId,
	client,
	canPreviewFiles,
	terminals,
	workspace,
	toasts,
	onPreviewImage,
}: {
	projects: readonly Project[];
	activeWorkspaceProjectId: string | null;
	client: HostClient;
	canPreviewFiles: boolean;
	terminals: TerminalStore;
	workspace: WorkspaceStore;
	toasts: WebAppToasts;
	onPreviewImage: (image: { url: string; name: string }) => void;
}) {
	const handleOpenFileLink = useCallback(
		(link: ChatFileLink) => {
			const project =
				projects.find((p) => p.id === activeWorkspaceProjectId) ?? null;
			if (!project) {
				toasts.show({ variant: "error", title: t("chat.fileLinkNoProject") });
				return;
			}
			let decodedPath: string;
			try {
				decodedPath = decodeFileUrlPath(link.url);
			} catch {
				toasts.show({ variant: "error", title: t("chat.fileLinkInvalid") });
				return;
			}
			const imageSource = projectImageForFilePath(project.path, decodedPath);
			if (imageSource.type === "project") {
				void client
					.readProjectImage(project.id, imageSource.path)
					.then((bytes) => {
						if (bytes.length > MAX_CHAT_IMAGE_BYTES) {
							throw new Error("image exceeds chat size limit");
						}
						onPreviewImage({
							url: `data:${imageSource.mimeType};base64,${bytesToBase64(bytes)}`,
							name: fileBasename(imageSource.path) || imageSource.path,
						});
					})
					.catch((error: unknown) => {
						toasts.show({
							variant: "error",
							title: t("chat.imageUnavailable"),
							description: userErrorMessage(error),
						});
					});
				return;
			}
			if (webFilePreviewKind(decodedPath) === null || !canPreviewFiles) {
				toasts.show({
					variant: "error",
					title: t("file.workspaceUnavailable"),
				});
				return;
			}
			const existing = workspace.findFile(project.id, decodedPath);
			if (existing) {
				terminals.select(null);
				workspace.selectFile(project.id, existing.path, link.lineRange, true);
			}
			void client
				.previewFileLink(project.id, link.url)
				.then((file) => {
					if (!file) {
						if (!existing) {
							toasts.show({
								variant: "error",
								title: t("file.workspaceUnavailable"),
							});
						}
						return;
					}
					terminals.select(null);
					// React WebUI previews one file at a time (no multi-file tab strip):
					// close other lingering files for this project before activating the new one.
					for (const open of workspace.files(project.id)) {
						if (open.path !== file.path) {
							workspace.closeFile(project.id, open.path);
						}
					}
					if (workspace.findFile(project.id, file.path)) {
						workspace.refreshFile(project.id, file);
						workspace.selectFile(project.id, file.path, link.lineRange, true);
					} else {
						workspace.openFile(project.id, file, link.lineRange);
					}
				})
				.catch((error: unknown) => {
					if (!existing) {
						toasts.show({
							variant: "error",
							title: t("chat.fileLinkOpenFailed"),
							description: userErrorMessage(error),
						});
					}
				});
		},
		[
			projects,
			activeWorkspaceProjectId,
			client,
			canPreviewFiles,
			terminals,
			workspace,
			toasts,
			onPreviewImage,
		],
	);

	const handleOpenToolFilePath = useCallback(
		(path: string, lineRange?: WorkspaceLineRange) => {
			const project =
				projects.find((p) => p.id === activeWorkspaceProjectId) ?? null;
			const resolved = resolveLiteralFileLink(path, project?.path);
			if (!resolved) {
				toasts.show({ variant: "error", title: t("chat.fileLinkInvalid") });
				return;
			}
			handleOpenFileLink({
				url: resolved.url,
				lineRange: lineRange ?? resolved.lineRange,
			});
		},
		[projects, activeWorkspaceProjectId, handleOpenFileLink, toasts],
	);

	return { handleOpenFileLink, handleOpenToolFilePath };
}

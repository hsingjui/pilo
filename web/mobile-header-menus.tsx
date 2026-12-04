import { type Accessor, Text, token, View } from "nsh";

import type { Project } from "@shared/api/projects-types";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import { compactMiddlePath } from "@shared/project-path";

import { setSessionArchivedWithToast } from "../app/shell/archive-session";
import type { AppToasts } from "../app/shell/app-toasts";
import { t } from "../app/shell/i18n";
import type { AppStore } from "../app/state/app-store";
import { Button } from "../app/ui/button";
import { Icon } from "../app/ui/icon";
import { menuListSpacing } from "../app/ui/menu-style";
import { MobileDropdownItem, MobileDropdownMenu } from "./mobile-dropdown-menu";

export function MobileWorkspaceActionsMenu(props: {
	open: Accessor<boolean>;
	onOpenChange: (open: boolean) => void;
	project: Accessor<Project | null>;
	canUseGit: () => boolean;
	canUseTerminal: () => boolean;
	onOpenGit: (projectId: string) => void;
	onOpenTerminal: (projectId: string) => void;
}) {
	return (
		<MobileDropdownMenu
			open={props.open()}
			onOpenChange={props.onOpenChange}
			align="end"
			offset={4}
			popupClass="w-fit"
			trigger={
				<Button
					testID="mobile-workspace-actions"
					variant="ghost"
					size="icon"
					class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
					accessibilityLabel={t("settings.remoteWorkspaceActions")}
				>
					<Icon name="FolderOpen" size={16} color={token("foreground")} />
				</Button>
			}
		>
			{() =>
				props.project() && props.canUseGit() ? (
					<MobileDropdownItem
						testID="mobile-open-git"
						class="gap-2.5 px-2.5"
						icon={<Icon name="GitBranch" size={16} />}
						onSelect={() => {
							const id = props.project()?.id;
							if (id) props.onOpenGit(id);
						}}
					>
						<Text class="font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight text-foreground">
							{() => t("file.viewChanges")}
						</Text>
					</MobileDropdownItem>
				) : null
			}
			{() =>
				props.project() && props.canUseTerminal() ? (
					<MobileDropdownItem
						testID="mobile-open-terminal"
						class="gap-2.5 px-2.5"
						icon={<Icon name="Terminal" size={16} />}
						onSelect={() => {
							const id = props.project()?.id;
							if (id) props.onOpenTerminal(id);
						}}
					>
						<Text class="font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight text-foreground">
							{() => t("terminal.show")}
						</Text>
					</MobileDropdownItem>
				) : null
			}
		</MobileDropdownMenu>
	);
}

export function MobileSessionHeaderMenu(props: {
	open: Accessor<boolean>;
	onOpenChange: (open: boolean) => void;
	store: AppStore;
	toasts: AppToasts;
	project: Accessor<Project | null>;
	headerTitle: Accessor<string>;
	openSessionId: Accessor<string | null>;
	openSessionPath: Accessor<string | null>;
	openSessionEntry: Accessor<SessionIndexEntry | null>;
	running: Accessor<boolean>;
	onCopyText: (text: string) => void;
	onOpenRename: (target: {
		projectId: string;
		sessionPath: string;
		title: string;
	}) => void;
	onRequestDelete: () => void;
}) {
	return (
		<MobileDropdownMenu
			open={props.open()}
			onOpenChange={props.onOpenChange}
			align="end"
			popupClass="w-72"
			trigger={
				<Button
					testID="mobile-session-menu-button"
					variant="ghost"
					size="icon"
					class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
					accessibilityLabel={t("chat.sessionMenu")}
				>
					<Icon name="MoreHorizontal" size={16} color={token("foreground")} />
				</Button>
			}
		>
			<View testID="mobile-session-menu-popup" style={menuListSpacing()}>
				<MobileDropdownItem
					testID="mobile-session-copy-id"
					class="px-2.5 py-1.5"
					disabled={!props.openSessionId()}
					onSelect={() => {
						const id = props.openSessionId();
						if (id) props.onCopyText(id);
					}}
				>
					<View class="min-w-0 flex-1 gap-0.5">
						<View class="flex-row items-center justify-between gap-2">
							<Text class="font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight text-foreground">
								{() => t("chat.sessionId")}
							</Text>
							<Icon
								name="Copy"
								size={13}
								color={token("muted-foreground")}
								style={{ opacity: 0.75 }}
							/>
						</View>
						<Text class="min-w-0 truncate font-mono text-xs text-(length:--pilo-ui-text-xs) leading-tight text-muted-foreground">
							{() => props.openSessionId() ?? "—"}
						</Text>
					</View>
				</MobileDropdownItem>
				<MobileDropdownItem
					testID="mobile-session-copy-path"
					class="px-2.5 py-1.5"
					disabled={!props.openSessionPath()}
					onSelect={() => {
						const path = props.openSessionPath();
						if (path) props.onCopyText(path);
					}}
				>
					<View class="min-w-0 flex-1 gap-0.5">
						<View class="flex-row items-center justify-between gap-2">
							<Text class="font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight text-foreground">
								{() => t("chat.sessionFilePath")}
							</Text>
							<Icon
								name="Copy"
								size={13}
								color={token("muted-foreground")}
								style={{ opacity: 0.75 }}
							/>
						</View>
						<Text
							class={`min-w-0 truncate text-xs text-(length:--pilo-ui-text-xs) leading-tight text-muted-foreground ${
								props.openSessionPath() ? "font-mono" : "font-sans"
							}`}
						>
							{() => {
								const path = props.openSessionPath();
								return path
									? compactMiddlePath(path, 34)
									: t("chat.sessionPathUnavailable");
							}}
						</Text>
					</View>
				</MobileDropdownItem>
				<View class="mx-1.5 my-1 h-px bg-(--pilo-menu-edge)" />
				<MobileDropdownItem
					testID="mobile-session-rename"
					class="gap-2.5 px-2.5 py-1.5"
					icon={<Icon name="Pencil" size={14} />}
					disabled={!props.openSessionPath() || !props.project()}
					onSelect={() => {
						const currentProject = props.project();
						const path = props.openSessionPath();
						if (currentProject && path) {
							props.onOpenRename({
								projectId: currentProject.id,
								sessionPath: path,
								title: props.headerTitle(),
							});
						}
					}}
				>
					<Text class="font-sans text-foreground">
						{() => t("chat.renameSession")}
					</Text>
				</MobileDropdownItem>
				<View class="mx-1.5 my-1 h-px bg-(--pilo-menu-edge)" />
				<MobileDropdownItem
					testID="mobile-header-archive"
					icon={
						<Icon
							name={
								props.openSessionEntry()?.archivedAt != null
									? "ArchiveRestore"
									: "Archive"
							}
							size={14}
						/>
					}
					disabled={
						!props.openSessionPath() ||
						!props.project() ||
						(props.openSessionEntry()?.archivedAt == null && props.running())
					}
					onSelect={() => {
						const current = props.project();
						const path = props.openSessionPath();
						const archived = props.openSessionEntry()?.archivedAt != null;
						if (current && path && (archived || !props.running())) {
							void setSessionArchivedWithToast(
								props.store,
								props.toasts,
								current.id,
								path,
								!archived,
							);
						}
					}}
				>
					<Text class="font-sans">
						{() =>
							t(
								props.openSessionEntry()?.archivedAt != null
									? "sidebar.unarchive"
									: props.running()
										? "sidebar.archiveRunning"
										: "sidebar.archive",
							)
						}
					</Text>
				</MobileDropdownItem>
				<MobileDropdownItem
					testID="mobile-session-delete"
					variant="destructive"
					class="gap-2.5 px-2.5 py-1.5"
					icon={<Icon name="Trash2" size={14} />}
					disabled={!props.openSessionPath() || !props.project()}
					onSelect={props.onRequestDelete}
				>
					<Text class="font-sans">{() => t("chat.deleteSession")}</Text>
				</MobileDropdownItem>
			</View>
		</MobileDropdownMenu>
	);
}

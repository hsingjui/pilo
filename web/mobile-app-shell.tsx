import {
	type Accessor,
	cleanup,
	computed,
	createMotion,
	effect,
	keyboardFrame,
	PanResponder,
	platform,
	reduceMotion,
	safeArea,
	signal,
	Text,
	token,
	untracked,
	View,
	windowSize,
} from "nsh";

import {
	chatSessionKey as formatChatSessionKey,
	parseChatSessionKey,
} from "@shared/api/chat-session-key";
import type { HostApiMethodName } from "@shared/api/host-methods";
import { isDefaultWorkspace } from "@shared/api/projects-types";
import { userErrorMessage } from "@shared/app-error";
import { resolveMobileComposerBottomPadding } from "@shared/mobile-viewport";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { webInputFontSize } from "@shared/web-font-scale";

import {
	AppToaster,
	AppToasts,
	AppToastStack,
	showToast,
} from "../app/shell/app-toasts";
import { followSavedAppearance } from "../app/shell/appearance";
import { isAppLocaleReady, t } from "../app/shell/i18n";
import { SessionLanding } from "../app/shell/landing";
import { indexedChatSessionId, openChatTarget } from "../app/shell/open-chat";
import {
	openMarkdownFileLink,
	openToolFilePath,
} from "../app/shell/open-file-link";
import type { SessionForker } from "../app/shell/session-fork";
import { sidebarGroups } from "../app/shell/sidebar-projects";
import type { ChatExtensionUi } from "../app/chat/chat-extension-ui";
import { ChatExtensionNotifications } from "../app/chat/chat-extension-notifications";
import { ChatHistorySkeleton } from "../app/chat/chat-history-skeleton";
import { chatListView } from "../app/chat/chat-list-view";
import type { ChatMarkdownFileLink } from "../app/chat/chat-markdown";
import {
	ChatMediaActions,
	type ChatImagePreview,
} from "../app/chat/chat-media-actions";
import {
	ChatReadingFont,
	chatReadingFont,
} from "../app/chat/chat-reading-font";
import { ChatTodoCapsule } from "../app/chat/chat-todo-capsule";
import { createChatUserImageReader } from "../app/chat/chat-user-image-cache";
import {
	ConversationColumn,
	ConversationColumnLayout,
} from "../app/chat/conversation-column";
import type { HostClient } from "@shared/api/host-client";
import type { DesktopShell } from "../app/shell/desktop-shell";
import type {
	WebRemoteConnectionState,
	WebRemoteRecoveryState,
} from "./web-host-transport";
import { createComposerAssistance } from "../app/composer/composer-assistance";
import type { ComposerStore } from "../app/composer/composer-store";
import { isTemporarySessionId } from "../app/state/app-state";
import type { AppStore } from "../app/state/app-store";
import type { ChatRunConfigStore } from "../app/state/chat-run-config";
import type { ChatTranscriptStore } from "../app/state/chat-transcript-store";
import type { ModelCatalogStore } from "../app/state/model-catalog";
import { TerminalStore } from "../app/state/terminal-store";
import { WorkspaceStore } from "../app/state/workspace-store";
import { Button } from "../app/ui/button";
import { writeClipboardText } from "../app/ui/clipboard";
import { Icon } from "../app/ui/icon";
import { MOTION } from "../app/ui/motion";
import { Spinner } from "../app/ui/spinner";
import { ErrorState } from "../app/ui/state-view";
import { mobileDrawerWidth } from "./mobile-drawer-layout";
import type { RemoteChatQueue } from "./remote-chat-queue";
import {
	MobileComposerSkeleton,
	MobileTextareaComposer,
} from "./mobile-textarea-composer";
import { MobileViewport } from "./mobile-viewport";
import { createWebColorScheme, WebColorScheme } from "./web-color-scheme";
import { consumeEarlyBootDraft, dismissEarlyBootShell } from "./web-early-boot";
import { createWebFontScale, WebFontScale } from "./web-font-scale";

export { MobileAuthRequiredView } from "./mobile-auth-required-view";

const SWIPE_OPEN_DISTANCE = 64;
const SWIPE_OPEN_VELOCITY = 350;
const SWIPE_OPEN_RATIO = 1.5;

// Keep a loaded panel mounted so switching back to chat preserves its state.
function lazyWorkspacePanel<T>(
	active: () => boolean,
	importPanel: () => Promise<T>,
) {
	const module = signal<T | "failed" | null>(null);
	let loading = false;
	let alive = true;
	cleanup(() => {
		alive = false;
	});
	const load = () => {
		const current = module();
		if (loading || (current && current !== "failed")) return;
		loading = true;
		module.set(null);
		void importPanel().then(
			(loaded) => {
				if (alive) module.set(loaded);
			},
			() => {
				loading = false;
				if (alive) module.set("failed");
			},
		);
	};
	effect(() => {
		if (active()) untracked(load);
	});
	return { module, load };
}

export interface MobileAppShellProps {
	store: AppStore;
	chat: Pick<
		ChatTranscriptStore,
		"state" | "messages" | "refresh" | "loadRange"
	> &
		Partial<
			Pick<
				ChatTranscriptStore,
				"messageCount" | "isPlaceholderFailed" | "retryPlaceholder"
			>
		>;
	composer: ComposerStore;
	initialProjectId?: string | null;
	queue?: RemoteChatQueue;
	extensionUi?: ChatExtensionUi;
	forker?: Pick<SessionForker, "state" | "forkAssistant">;
	forkDisabled?: Accessor<boolean>;
	runConfig?: Pick<
		ChatRunConfigStore,
		| "state"
		| "setModel"
		| "setThinkingLevel"
		| "cycleScopeModel"
		| "scopeModels"
		| "catalogReady"
	>;
	catalog?: Pick<ModelCatalogStore, "state" | "refresh" | "saveScope">;
	searchSessions?: Pick<HostClient, "searchSessions">;
	shell?: Pick<DesktopShell, "openExternal" | "saveImage">;
	workspaceClient?: HostClient;
	assistanceClient?: HostClient;
	canUseWorkspace?: (...methods: HostApiMethodName[]) => boolean;
	connectionState: Accessor<WebRemoteConnectionState>;
	recoveryState: Accessor<WebRemoteRecoveryState>;
	onReconnect?: () => void;
	onSignOut?: () => void;
	onPauseCacheKeepAlive?: (sessionKey: string) => void;
	onDefaultWorkspaceShown?: (connectionId: string, shown: boolean) => void;
	readProjectImage?: (projectId: string, path: string) => Promise<Uint8Array>;
	readHistoryImage?: (
		projectId: string,
		sessionPath: string,
		imageId: string,
	) => Promise<Uint8Array>;
	toasts?: AppToasts;
}

/**
 * Single-column mobile chat workspace for nsh Web, aligned with React's Remote WebUI:
 * - Borderless top header (overlays centered empty landing) with Drawer, New Chat,
 *   Temporary Chat toggle, and Session info menu
 * - Slide-out session drawer (button + left-edge swipe strip) + CommandPalette search
 * - Virtualized conversation with streaming & scroll-following
 * - Floating connection/recovery NoticeCard above the native `<textarea>` composer
 * - Safe-area + software keyboard inset handling for iOS Safari & Android Chrome
 */
export function MobileAppShell(props: MobileAppShellProps) {
	const { store, chat, composer } = props;
	const toasts = props.toasts ?? new AppToasts();
	const drawerOpen = signal(false);
	const drawerDragProgress = signal<number | null>(null);
	const searchOpen = signal(false);
	const searchModule = signal<
		typeof import("../app/shell/command-palette") | null
	>(null);
	let searchLoading = false;
	let alive = true;
	cleanup(() => {
		alive = false;
	});
	const openSearch = () => {
		if (searchModule()) {
			searchOpen.set(true);
			return;
		}
		if (searchLoading) return;
		searchLoading = true;
		void import("../app/shell/command-palette").then(
			(module) => {
				if (!alive) return;
				searchOpen.set(true);
				searchModule.set(module);
			},
			() => {
				if (!alive) return;
				searchLoading = false;
				showToast(toasts, { variant: "error", title: t("common.loadFailed") });
			},
		);
	};
	const previewImage = signal<ChatImagePreview | null>(null);
	const workspaceMenuOpen = signal(false);
	const sessionMenuOpen = signal(false);
	const renamingSession = signal<{
		projectId: string;
		sessionPath: string;
		title: string;
	} | null>(null);
	const renameValue = signal("");
	const renaming = signal(false);
	const confirmingHeaderDelete = signal(false);

	// A reconnect can deliver a new ready snapshot without changing the view.
	const status = computed(() => store.state().status.type);
	const startupError = () => {
		const startup = store.state().status;
		return startup.type === "failed" ? startup.message : "";
	};
	const project = computed(() => {
		const { projects, navigation } = store.state();
		return projects.find(({ id }) => id === navigation.projectId) ?? null;
	});
	const workspace = new WorkspaceStore();
	const terminals =
		props.workspaceClient && new TerminalStore(props.workspaceClient);
	cleanup(() => terminals?.dispose());
	const workspaceClient = props.workspaceClient;
	const canUse = (...methods: HostApiMethodName[]) =>
		!!workspaceClient && props.canUseWorkspace?.(...methods) === true;
	const canUseGit = () => canUse("git.status", "git.diff");
	const canPreview = () => canUse("project.file.preview");
	const canUseTerminal = () =>
		canUse(
			"terminal.open",
			"terminal.write",
			"terminal.resize",
			"terminal.close",
		);
	const activeFile = computed(() =>
		canPreview() ? workspace.activeFile(project()?.id) : null,
	);
	const activeGit = computed(() => {
		const id = project()?.id;
		return id && canUseGit() && workspace.isGitActive(id) ? id : null;
	});
	const activeTerminal = computed(() =>
		canUseTerminal() ? (terminals?.activeTab(project()?.id) ?? null) : null,
	);
	const terminalPanel = lazyWorkspacePanel(
		() => !!activeTerminal(),
		() => import("../app/shell/terminal-view"),
	);
	const gitPanel = lazyWorkspacePanel(
		() => !!activeGit(),
		() => import("../app/shell/git-workspace-view"),
	);
	const filePanel = lazyWorkspacePanel(
		() => !!activeFile(),
		() => import("../app/shell/file-preview-view"),
	);
	const imageLightboxPanel = lazyWorkspacePanel(
		() => previewImage() !== null,
		() => import("../app/chat/chat-image-lightbox"),
	);
	const drawerPanel = lazyWorkspacePanel(
		() => drawerOpen() || drawerDragProgress() !== null,
		() => import("./mobile-drawer"),
	);
	const headerMenusPanel = lazyWorkspacePanel(
		() => workspaceMenuOpen() || sessionMenuOpen(),
		() => import("./mobile-header-menus"),
	);
	const sessionDialogsPanel = lazyWorkspacePanel(
		() => renamingSession() !== null || confirmingHeaderDelete(),
		() => import("./mobile-session-dialogs"),
	);
	const conversationView = computed(() => {
		const current = chat.state();
		const count = chat.messageCount
			? chat.messageCount()
			: chat.messages().length;
		return chatListView(current, count);
	});
	const conversationNeeded = computed(() => {
		const current = chat.state();
		const view = conversationView();
		return (
			(view !== "empty" && view !== "closed") ||
			current.waitingForReply === true ||
			current.abortUnconfirmed === true ||
			composer.compacting()
		);
	});
	const conversationActivated = signal(false);
	effect(() => {
		if (conversationNeeded() && !untracked(conversationActivated)) {
			conversationActivated.set(true);
		}
	});
	const conversationPanel = lazyWorkspacePanel(
		() => conversationNeeded() || drawerOpen(),
		() => import("./mobile-chat-conversation"),
	);
	// Warm the drawer/menus chunk (overlays side WASM) and conversation chunk (TextView WASM)
	// in staged idle timers after the first ready frame on Web.
	let drawerWarmTimer: ReturnType<typeof setTimeout> | undefined;
	let conversationWarmTimer: ReturnType<typeof setTimeout> | undefined;
	cleanup(() => {
		clearTimeout(drawerWarmTimer);
		clearTimeout(conversationWarmTimer);
	});
	effect(() => {
		if (
			platform.os !== "web" ||
			status() !== "ready" ||
			drawerPanel.module() !== null ||
			drawerWarmTimer !== undefined
		) {
			return;
		}
		drawerWarmTimer = setTimeout(() => {
			drawerWarmTimer = undefined;
			if (alive) {
				drawerPanel.load();
				headerMenusPanel.load();
			}
		}, 300);
	});
	effect(() => {
		if (
			platform.os !== "web" ||
			status() !== "ready" ||
			conversationPanel.module() !== null ||
			conversationWarmTimer !== undefined
		) {
			return;
		}
		conversationWarmTimer = setTimeout(() => {
			conversationWarmTimer = undefined;
			if (alive) conversationPanel.load();
		}, 800);
	});
	const selectedPanel = () =>
		activeTerminal()
			? terminalPanel
			: activeFile()
				? filePanel
				: activeGit()
					? gitPanel
					: null;
	const workspaceShowing = () => selectedPanel() !== null;
	const showChat = () => {
		workspace.selectChat(project()?.id);
		terminals?.select(null);
	};
	effect(() => {
		const projects = store.state().projects.map(({ id }) => id);
		untracked(() => {
			workspace.reconcileProjects(projects);
			terminals?.reconcileProjects(new Set(projects));
		});
	});
	const claudeTheme = computed(
		() => store.state().themeSettings?.themeFamily === "claude",
	);
	const conversationLayout = computed(() => {
		const width = windowSize().width;
		return {
			claude: claudeTheme(),
			narrow: width < 640,
			fullWidth: width < 768,
		};
	});

	const webColorScheme = WebColorScheme() ?? createWebColorScheme();
	const webFontScale = WebFontScale() ?? createWebFontScale();
	const readingFontFamily = computed(
		() => store.state().preferences?.values.readingFontFamily,
	);
	const readingFont = computed(() =>
		chatReadingFont({
			readingFontSize: webFontScale.metrics().readingFontSize,
			readingFontFamily: readingFontFamily(),
		}),
	);

	const chatTarget = computed(() => openChatTarget(store.state()), {
		equals: (previous, next) =>
			previous?.sessionKey === next?.sessionKey &&
			previous?.projectId === next?.projectId &&
			previous?.sessionPath === next?.sessionPath,
	});
	const chatSessionKey = computed(() => chatTarget()?.sessionKey ?? null);

	effect(() => {
		const target = chatTarget();
		untracked(() => composer.setTarget(target));
	});

	const modalOpen = () =>
		Boolean(
			previewImage() ||
			searchOpen() ||
			renamingSession() ||
			confirmingHeaderDelete() ||
			props.extensionUi?.dialog(chatSessionKey() ?? undefined).length,
		);
	const composerVisible = () =>
		status() === "ready" &&
		!drawerOpen() &&
		!workspaceShowing() &&
		!modalOpen();
	composer.followVisibleSendIssue(composerVisible);

	const connected = () => props.connectionState() === "connected";
	const assistanceActive = () => connected() && composerVisible();
	const assistanceClient = props.assistanceClient;
	const assistance =
		assistanceClient &&
		createComposerAssistance(
			assistanceClient,
			store,
			() => {
				const target = composer.target();
				const sessionKey = target?.sessionKey ?? null;
				const currentProject = project();
				const config = props.runConfig?.state();
				const currentConfig = config?.sessionKey === sessionKey ? config : null;
				const draft = composer.state();
				const transcript = chat.state();
				return {
					projectId: target?.projectId ?? null,
					connectionId:
						currentProject && currentProject.id === target?.projectId
							? currentProject.connection.id
							: "",
					sessionKey,
					sessionId:
						currentConfig?.session?.sessionId ??
						indexedChatSessionId(store.state(), target),
					draft: draft.value,
					hasAttachments:
						draft.images.length > 0 ||
						composer.mentionDraft().references.length > 0,
					connected: connected(),
					active: assistanceActive() && sessionKey === chatSessionKey(),
					busy:
						draft.sending ||
						composer.running() ||
						Boolean(transcript.conversation?.active),
					blocked:
						draft.composing ||
						composer.readOnly() ||
						Boolean(currentConfig?.headerMissing) ||
						modalOpen(),
					model: currentConfig?.model ?? null,
					loading:
						transcript.sessionKey !== sessionKey ||
						transcript.status !== "ready",
				};
			},
			assistanceClient.eventStream(),
		);

	// After a refresh, reopen an unsent draft in the restored project, not a saved session.
	let restoring = true;
	effect(() => {
		const state = store.state();
		if (state.status.type !== "ready") return;
		const restoreDraft = restoring;
		restoring = false;
		if (state.navigation.session) return;
		const projects = sidebarGroups(state.projects).flatMap(
			(group) => group.projects,
		);
		const firstProject = projects.find(
			(project) => !isDefaultWorkspace(project),
		);
		const defaultWorkspaceVisibility =
			state.preferences?.values.defaultWorkspaceVisibility;
		const restored =
			restoreDraft &&
			projects.find(
				(project) =>
					project.id === props.initialProjectId &&
					(!firstProject ||
						!isDefaultWorkspace(project) ||
						defaultWorkspaceVisibility?.[project.connection.id] === true),
			);
		const projectId =
			state.navigation.projectId ??
			(restored || firstProject || projects[0])?.id;
		if (!projectId) return;
		const draft =
			restoreDraft &&
			[...(state.unsentDrafts ?? [])].find(
				([, draft]) => draft.projectId === projectId,
			);
		const sessionId = draft && parseChatSessionKey(draft[0])?.[1];
		untracked(() => {
			if (sessionId) store.selectDraft(projectId, sessionId);
			else store.selectProject(projectId);
		});
	});

	// Dismiss the instant HTML pre-boot shell once the real mobile shell has status ready/failed/closed
	// and the active locale catalog has settled, transferring any draft typed before WASM finished.
	let earlyBootHandled = false;
	effect(() => {
		const current = status();
		if (current === "starting") return;
		if (!isAppLocaleReady()) return;
		if (current !== "ready") {
			dismissEarlyBootShell();
			return;
		}
		if (!earlyBootHandled && composer.target()) {
			earlyBootHandled = true;
			untracked(() => {
				const draft = consumeEarlyBootDraft();
				if (draft?.text) {
					const existing = composer.state().value;
					const combined = existing ? `${existing}\n${draft.text}` : draft.text;
					composer.setValue(
						combined,
						existing
							? combined.length
							: (draft.selectionEnd ?? draft.text.length),
					);
				}
				dismissEarlyBootShell();
			});
		} else if (earlyBootHandled) {
			dismissEarlyBootShell();
		}
	});
	// Safety net: if a Host has zero projects (no composer target), still dismiss on ready.
	effect(() => {
		if (
			status() === "ready" &&
			isAppLocaleReady() &&
			store.state().projects.length === 0
		) {
			dismissEarlyBootShell();
		}
	});

	followSavedAppearance(store.state, {
		schemeOverride: webColorScheme.preference,
		uiTextScale: () => webFontScale.metrics().uiTextScale,
		codeFontSizeOverride: () => webFontScale.metrics().codeFontSize,
	});

	const openSessionEntry = computed(() => {
		const state = store.state();
		const open = state.navigation.session;
		if (!open?.sessionPath) return null;
		return (
			state.sessionIndexes[open.projectId]?.sessions.find(
				(entry) => entry.sessionPath === open.sessionPath,
			) ?? null
		);
	});
	const temporaryOpen = computed(() =>
		isTemporarySessionId(store.state().navigation.session?.sessionId),
	);
	const savedSessionOpen = computed(
		() =>
			!temporaryOpen() &&
			Boolean(
				store.state().navigation.session?.sessionPath ||
				props.runConfig?.state()?.session?.sessionPath,
			),
	);
	const hasMessages = computed(
		() =>
			(chat.messageCount ? chat.messageCount() : chat.messages().length) > 0,
	);
	const showHeaderTitle = computed(
		() => temporaryOpen() || savedSessionOpen() || hasMessages(),
	);
	const headerOverlay = computed(
		() =>
			status() === "starting" ||
			(status() === "ready" &&
				!hasMessages() &&
				chat.state().status !== "loading"),
	);
	const headerTitle = computed(
		() =>
			openSessionEntry()?.titleOverride ??
			props.runConfig?.state()?.session?.name ??
			openSessionEntry()?.name ??
			openSessionEntry()?.firstUserMessagePreview ??
			(temporaryOpen() ? t("app.temporaryChat") : t("app.newChat")),
	);
	const openSessionId = computed(
		() =>
			openSessionEntry()?.piSessionId ??
			props.runConfig?.state()?.session?.sessionId ??
			null,
	);
	const openSessionPath = computed(
		() =>
			store.state().navigation.session?.sessionPath ??
			props.runConfig?.state()?.session?.sessionPath ??
			null,
	);

	const copyText = (text: string) => {
		void writeClipboardText(text)
			.then(() =>
				showToast(toasts, { variant: "success", title: t("chat.copied") }),
			)
			.catch(() =>
				showToast(toasts, { variant: "error", title: t("chat.copyFailed") }),
			);
	};

	const fileOpenContext = {
		project,
		get workspace() {
			return canPreview() ? workspace : undefined;
		},
		get previewFileLink() {
			return canPreview() && workspaceClient
				? (id: string, url: string) => workspaceClient.previewFileLink(id, url)
				: undefined;
		},
		onFileActivated: () => terminals?.select(null),
		readProjectImage: props.readProjectImage,
		openImage: (image: ChatImagePreview) => previewImage.set(image),
		toasts,
	};
	const handleFileLink = (link: ChatMarkdownFileLink) =>
		openMarkdownFileLink(fileOpenContext, link);
	const mediaActions = {
		openImage: fileOpenContext.openImage,
		project,
		onFileLink: handleFileLink,
		openFile: (path: string, lineRange?: WorkspaceLineRange) =>
			openToolFilePath(fileOpenContext, path, lineRange),
		sessionMentions: () => composer.sessionsByValue(),
		readUserImage: createChatUserImageReader(() => {
			const session = store.openSession();
			const read = props.readHistoryImage;
			if (!session || !read) return null;
			const { projectId } = session;
			let sessionPath = session.sessionPath;
			if (!sessionPath) {
				const config = props.runConfig?.state();
				if (
					config &&
					config.sessionKey === chatSessionKey() &&
					config.projectId === projectId
				) {
					sessionPath = config.session?.sessionPath;
				}
			}
			return { projectId, sessionPath, sessionKey: chatSessionKey(), read };
		}),
	};

	const newChat = (projectId?: string) => {
		showChat();
		const targetId = projectId ?? project()?.id;
		if (targetId) store.selectProject(targetId);
	};

	const toggleTemporaryChat = () => {
		showChat();
		const targetId = project()?.id;
		if (!targetId) return;
		if (temporaryOpen()) {
			store.selectProject(targetId);
		} else {
			store.selectTemporary(targetId);
		}
	};

	const openRenameDialog = (target: {
		projectId: string;
		sessionPath: string;
		title: string;
	}) => {
		renameValue.set(target.title);
		renamingSession.set(target);
	};

	const submitRename = () => {
		const target = renamingSession();
		if (!target || renaming()) return;
		const nextTitle = renameValue().trim();
		if (!nextTitle) return;
		renaming.set(true);
		void store
			.renameSession(target.projectId, target.sessionPath, nextTitle)
			.then(() => {
				renamingSession.set(null);
			})
			.catch((error: unknown) => {
				showToast(toasts, {
					variant: "error",
					title: t("chat.renameSessionFailed"),
					description: userErrorMessage(error),
				});
			})
			.finally(() => {
				renaming.set(false);
			});
	};

	const openExtensionSession = (projectId: string, sessionKey: string) => {
		const state = store.state();
		const active = state.chatSessions.find(
			(item) => item.sessionKey === sessionKey,
		);
		if (active?.sessionPath) {
			store.selectSession(projectId, active.sessionPath);
			return;
		}
		const indexed = state.sessionIndexes[projectId]?.sessions.find(
			(entry) =>
				formatChatSessionKey(projectId, entry.piSessionId) === sessionKey,
		);
		if (indexed?.sessionPath) {
			store.selectSession(projectId, indexed.sessionPath);
			return;
		}
		const parsed = parseChatSessionKey(sessionKey);
		if (parsed && parsed[0] === projectId && parsed[1]) {
			store.selectDraft(projectId, parsed[1]);
			return;
		}
		store.selectProject(projectId);
	};

	const cacheNoticeSessions = computed(() => {
		const sessionKey = chatSessionKey();
		return sessionKey ? [sessionKey] : [];
	});
	const cacheKeepAliveStatusFor = (sessionKey: string) =>
		store.state().chatSessions.find((item) => item.sessionKey === sessionKey)
			?.cacheKeepAlive ?? null;
	const hasCacheNotice = computed(() =>
		cacheNoticeSessions().some((key) => cacheKeepAliveStatusFor(key) !== null),
	);
	const cacheKeepAlivePanel = lazyWorkspacePanel(
		() => hasCacheNotice(),
		() => import("../app/chat/cache-keep-alive-notice"),
	);
	const pendingQueuePanel = lazyWorkspacePanel(
		() => (props.queue?.items(chatSessionKey()).length ?? 0) > 0,
		() => import("../app/chat/chat-pending-queue"),
	);
	const extensionPromptPanel = lazyWorkspacePanel(
		() =>
			(props.extensionUi?.dialog(chatSessionKey() ?? undefined).length ?? 0) >
			0,
		() => import("../app/chat/chat-extension-prompt"),
	);
	const showWorkspaceActions = computed(() =>
		Boolean(project() && (canUseGit() || canUseTerminal())),
	);

	// Restrict drawer swipe-open to the left edge (64px) so horizontal gestures
	// inside wide code blocks and tables never accidentally open the drawer, while
	// leaving room past iOS Safari's system back-swipe edge.
	const drawerDragVelocity = signal(0);
	const updateDragProgress = (dx: number) => {
		const width = mobileDrawerWidth(windowSize().width);
		drawerDragProgress.set(Math.max(0, Math.min(1, dx / width)));
	};
	const openPan = PanResponder.create({
		onMoveShouldSetPanResponder: (_event, gesture) =>
			!drawerOpen() &&
			!searchOpen() &&
			!previewImage() &&
			!renamingSession() &&
			!confirmingHeaderDelete() &&
			gesture.numberActiveTouches === 1 &&
			gesture.x0 <= 64 &&
			gesture.dx >= 10 &&
			gesture.dx > Math.abs(gesture.dy) * SWIPE_OPEN_RATIO,
		onPanResponderGrant: (_event, gesture) => {
			drawerDragVelocity.set(0);
			updateDragProgress(gesture.dx);
		},
		onPanResponderMove: (_event, gesture) => {
			updateDragProgress(gesture.dx);
		},
		onPanResponderRelease: (_event, gesture) => {
			const width = mobileDrawerWidth(windowSize().width);
			drawerDragVelocity.set(width > 0 ? gesture.vx / width : 0);
			drawerDragProgress.set(null);
			if (
				gesture.dx >= SWIPE_OPEN_DISTANCE ||
				(gesture.dx >= 24 && gesture.vx > SWIPE_OPEN_VELOCITY)
			) {
				drawerOpen.set(true);
			}
		},
		onPanResponderTerminate: () => {
			drawerDragVelocity.set(0);
			drawerDragProgress.set(null);
		},
		onPanResponderTerminationRequest: () => false,
	});

	const viewport = MobileViewport();
	const composerBottomPadding = computed(() =>
		resolveMobileComposerBottomPadding({
			managed: viewport.managed(),
			keyboardOpen: viewport.keyboardOpen(),
			keyboardHeight: viewport.managed() ? 0 : keyboardFrame().height,
			safeAreaBottom: viewport.safeAreaBottom(),
		}),
	);

	const runConfigProps = props.runConfig
		? {
				config: () => props.runConfig?.state() ?? null,
				models: () => props.catalog?.state()?.catalog?.models ?? [],
				scopeModels: () => props.runConfig?.scopeModels ?? [],
				scope: () => props.catalog?.state()?.scope ?? null,
				scopeReady: () => props.runConfig?.catalogReady ?? false,
				loading: () => {
					const catalog = props.catalog?.state();
					return !catalog?.loaded || catalog.refreshing;
				},
				error: () => props.catalog?.state()?.error ?? null,
				savingScope: () => props.catalog?.state()?.savingScope ?? false,
				onModel: (model: Parameters<ChatRunConfigStore["setModel"]>[0]) =>
					void props.runConfig?.setModel(model),
				onThinking: (
					level: Parameters<ChatRunConfigStore["setThinkingLevel"]>[0],
				) => void props.runConfig?.setThinkingLevel(level),
				onRefresh: props.catalog
					? () => void props.catalog?.refresh()
					: undefined,
				onSaveScope: props.catalog
					? (models: Parameters<ModelCatalogStore["saveScope"]>[0]) =>
							props.catalog!.saveScope(models)
					: undefined,
			}
		: undefined;

	const showConnectionNotice = computed(
		() =>
			props.connectionState() !== "connected" ||
			props.recoveryState() === "recovered",
	);

	const renderConnectionNotice = () => {
		if (!showConnectionNotice()) return null;
		const conn = props.connectionState();
		const recovered =
			conn === "connected" && props.recoveryState() === "recovered";
		const offline = conn === "offline";
		const incompatible = conn === "incompatible";
		const enter = createMotion({
			enter: reduceMotion()
				? {
						keyframes: { opacity: [0, 1] },
						duration: 80,
						easing: MOTION.easing.standardTuple,
					}
				: {
						keyframes: { opacity: [0, 1], translateY: [6, 0] },
						duration: MOTION.duration.surfaceIn,
						easing: MOTION.easing.standardTuple,
					},
		});
		cleanup(() => enter.stop());
		return (
			<View
				testID="mobile-connection-banner"
				role="alert"
				class="mb-1.5 min-w-0 flex-row items-center gap-2.5 rounded-xl border border-border/60 bg-muted px-3 py-2"
				style={enter.style}
			>
				{recovered ? (
					<Icon name="CircleCheck" size={14} color={token("status-success")} />
				) : offline ? (
					<Icon name="WifiOff" size={14} color={token("status-warning")} />
				) : (
					<Spinner size={14} color={token("muted-foreground")} />
				)}
				<View class="min-w-0 flex-1">
					<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug font-medium text-foreground/85">
						{recovered
							? t("settings.remoteConnected")
							: incompatible
								? t("settings.remoteProtocolIncompatible")
								: offline
									? t("settings.remoteOffline")
									: t("settings.remoteConnectionLost")}
					</Text>
					{!recovered && !incompatible ? (
						<Text class="mt-0.5 font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
							{offline
								? t("settings.remoteOfflineDescription")
								: t("settings.remoteReconnecting")}
						</Text>
					) : null}
				</View>
				{conn !== "connected" && !incompatible && props.onReconnect ? (
					<Button
						testID="mobile-reconnect-button"
						variant="ghost"
						size="sm"
						class="min-h-10 shrink-0 gap-1.5 px-2.5"
						onPress={props.onReconnect}
					>
						<Icon
							name="RefreshCw"
							size={13}
							color={token("muted-foreground")}
						/>
						<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
							{() => t("common.retry")}
						</Text>
					</Button>
				) : null}
			</View>
		);
	};

	const renderBackgroundExtensionNotice = () => {
		const pending = props.extensionUi?.backgroundDialog(
			chatSessionKey() ?? undefined,
		);
		if (!pending) return null;
		return (
			<View
				testID="mobile-background-extension-banner"
				role="alert"
				class="mb-1.5 min-w-0 flex-row items-center gap-2 rounded-xl border border-border/60 bg-muted py-1 pl-3 pr-1.5"
			>
				<Icon name="Bell" size={14} color={token("status-warning")} />
				<Text class="min-w-0 flex-1 font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug font-medium text-foreground/85">
					{() => t("chat.extensionPendingInOtherSession")}
				</Text>
				<Button
					testID="mobile-background-extension-open"
					variant="secondary"
					size="sm"
					class="min-h-10 shrink-0 px-3"
					onPress={() =>
						openExtensionSession(
							pending.target.projectId,
							pending.target.sessionKey,
						)
					}
				>
					<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-foreground">
						{() => t("chat.extensionSwitchToSession")}
					</Text>
				</Button>
			</View>
		);
	};

	const renderHeader = () => (
		<View
			testID="mobile-header"
			class={`mt-0.5 h-11 shrink-0 flex-row items-center bg-background px-1.5 ${
				headerOverlay() && !workspaceShowing()
					? "absolute inset-x-0 top-0 z-30"
					: "relative"
			}`}
		>
			<Button
				testID="mobile-menu-button"
				variant="ghost"
				size="icon"
				class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
				accessibilityLabel={t("navigation.expandSidebar")}
				onPress={() => drawerOpen.set(true)}
			>
				<Icon name="PanelLeft" size={16} color={token("muted-foreground")} />
			</Button>

			<View class="min-w-0 flex-1 flex-row items-center pr-1">
				{() =>
					showHeaderTitle() ? (
						<View
							class={`min-w-0 max-w-full flex-row items-center gap-1.5 rounded-(--pilo-mobile-radius-md) ${
								temporaryOpen()
									? "h-8 border border-dashed border-border/70 px-2"
									: "pr-2"
							}`}
						>
							{temporaryOpen() ? (
								<Icon
									name="MessageSquareDashed"
									size={14}
									color={token("foreground")}
								/>
							) : null}
							<Text
								testID="mobile-header-title"
								class="min-w-0 shrink truncate font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight text-foreground"
							>
								{headerTitle}
							</Text>
						</View>
					) : null
				}
			</View>

			<View class="shrink-0 flex-row items-center gap-0.5 pr-0.5">
				{() => {
					const starting = status() === "starting";
					if (!starting && !showWorkspaceActions()) return null;
					const loaded = headerMenusPanel.module();
					return untracked(() => {
						if (starting || !loaded || loaded === "failed") {
							return (
								<Button
									testID="mobile-workspace-actions"
									variant="ghost"
									size="icon"
									class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
									disabled={starting}
									accessibilityLabel={t("settings.remoteWorkspaceActions")}
									onPress={() => workspaceMenuOpen.set(true)}
								>
									<Icon
										name="FolderOpen"
										size={16}
										color={token("foreground")}
									/>
								</Button>
							);
						}
						const { MobileWorkspaceActionsMenu } = loaded;
						return (
							<MobileWorkspaceActionsMenu
								open={workspaceMenuOpen}
								onOpenChange={(next) => workspaceMenuOpen.set(next)}
								project={project}
								canUseGit={canUseGit}
								canUseTerminal={canUseTerminal}
								onOpenGit={(id) => {
									terminals?.select(null);
									workspace.openGit(id);
								}}
								onOpenTerminal={(id) => {
									if (!terminals) return;
									workspace.selectChat(id);
									void terminals.selectOrOpen(id).catch((error: unknown) => {
										showToast(toasts, {
											variant: "error",
											title: t("terminal.openFailed"),
											description: userErrorMessage(error),
										});
									});
								}}
							/>
						);
					});
				}}
				<Button
					testID="mobile-new-chat-button"
					variant="ghost"
					size="icon"
					class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
					disabled={!project()}
					accessibilityLabel={t("app.newChat")}
					onPress={() => newChat()}
				>
					<Icon name="SquarePen" size={16} color={token("foreground")} />
				</Button>

				<Button
					testID="mobile-temporary-chat-button"
					variant="ghost"
					size="icon"
					class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
					disabled={!project()}
					selected={temporaryOpen()}
					accessibilityLabel={t("app.temporaryChat")}
					onPress={toggleTemporaryChat}
				>
					<Icon
						name="MessageSquareDashed"
						size={16}
						color={token(temporaryOpen() ? "primary" : "foreground")}
					/>
				</Button>

				{() => {
					if (!savedSessionOpen()) return null;
					const loaded = headerMenusPanel.module();
					return untracked(() => {
						if (!loaded || loaded === "failed") {
							return (
								<Button
									testID="mobile-session-menu-button"
									variant="ghost"
									size="icon"
									class="size-11 shrink-0 rounded-(--pilo-mobile-radius-md)"
									accessibilityLabel={t("chat.sessionMenu")}
									onPress={() => sessionMenuOpen.set(true)}
								>
									<Icon
										name="MoreHorizontal"
										size={16}
										color={token("foreground")}
									/>
								</Button>
							);
						}
						const { MobileSessionHeaderMenu } = loaded;
						return (
							<MobileSessionHeaderMenu
								open={sessionMenuOpen}
								onOpenChange={(next) => sessionMenuOpen.set(next)}
								store={store}
								toasts={toasts}
								project={project}
								headerTitle={headerTitle}
								openSessionId={openSessionId}
								openSessionPath={openSessionPath}
								openSessionEntry={openSessionEntry}
								running={() => composer.running()}
								onCopyText={copyText}
								onOpenRename={openRenameDialog}
								onRequestDelete={() => confirmingHeaderDelete.set(true)}
							/>
						);
					});
				}}
			</View>
		</View>
	);

	return (
		<AppToaster.Provider value={toasts}>
			<ChatMediaActions.Provider value={mediaActions}>
				<ConversationColumnLayout.Provider value={conversationLayout}>
					<ChatReadingFont.Provider value={readingFont}>
						<View
							testID="mobile-app"
							class="relative flex-1 flex-col bg-background"
							style={{
								paddingTop: viewport.safeAreaTop(),
								paddingLeft: safeArea().left,
								paddingRight: safeArea().right,
							}}
						>
							<View class="relative min-h-0 min-w-0 flex-1 flex-col">
								{renderHeader()}

								{/* Main conversation & composer body */}
								<View class="relative min-h-0 min-w-0 flex-1 flex-col">
									{() => {
										const current = status();
										if (current === "starting") {
											return (
												<View class="min-h-0 flex-1 flex-col">
													<View
														testID="mobile-workspace-swipe"
														{...openPan.panHandlers}
														panActivation={{
															activeOffsetX: 14,
															failOffsetY: 12,
														}}
														class="min-h-0 min-w-0 flex-1 items-center justify-center p-6"
													>
														<SessionLanding loading touch />
													</View>
													<View
														class="relative z-20 -mt-4 w-full shrink-0"
														style={{ paddingBottom: composerBottomPadding() }}
													>
														<ConversationColumn>
															<MobileComposerSkeleton showModel />
														</ConversationColumn>
													</View>
												</View>
											);
										}
										if (current === "failed") {
											return (
												<View
													testID="mobile-workspace-swipe"
													{...openPan.panHandlers}
													panActivation={{ activeOffsetX: 14, failOffsetY: 12 }}
													class="flex-1 items-center justify-center p-6"
												>
													<ErrorState
														testID="mobile-startup-failed"
														title={() => t("common.loadFailed")}
														description={startupError}
														onRetry={() => store.retry()}
														retryLabel={() => t("common.retry")}
														retryTestID="mobile-startup-retry"
													/>
												</View>
											);
										}
										if (current === "closed") {
											return (
												<View
													testID="mobile-workspace-swipe"
													{...openPan.panHandlers}
													panActivation={{ activeOffsetX: 14, failOffsetY: 12 }}
													class="flex-1 items-center justify-center p-6"
												>
													<ErrorState
														testID="mobile-runtime-stopped"
														title={() => t("app.runtimeStopped")}
														description={() =>
															t("app.runtimeStoppedDescription")
														}
													/>
												</View>
											);
										}

										return (
											<View class="min-h-0 min-w-0 flex-1 flex-col">
												<View
													testID="mobile-workspace-swipe"
													{...openPan.panHandlers}
													panActivation={{ activeOffsetX: 14, failOffsetY: 12 }}
													class="min-h-0 min-w-0 flex-1"
												>
													{() => {
														if (!conversationActivated()) {
															return (
																<View
																	testID="chat-message-list"
																	class="min-h-0 min-w-0 flex-1"
																>
																	{() =>
																		conversationView() === "closed" ? null : (
																			<View
																				testID="chat-empty"
																				class="min-h-0 flex-1 items-center justify-center p-6"
																			>
																				<SessionLanding
																					store={store}
																					project={project}
																					touch
																					availableHeight={
																						viewport.availableHeight
																					}
																				/>
																			</View>
																		)
																	}
																</View>
															);
														}
														const loaded = conversationPanel.module();
														if (loaded === "failed") {
															return (
																<ErrorState
																	class="flex-1"
																	title={() => t("common.loadFailed")}
																	retryLabel={() => t("common.retry")}
																	onRetry={conversationPanel.load}
																/>
															);
														}
														if (!loaded) {
															return (
																<View
																	testID="chat-message-list"
																	class="min-h-0 min-w-0 flex-1"
																>
																	<ChatHistorySkeleton />
																</View>
															);
														}
														const { MobileChatConversation } = loaded;
														return (
															<MobileChatConversation
																store={store}
																chat={chat}
																composer={composer}
																project={project}
																canForkAssistant={() =>
																	!!chatTarget()?.sessionPath
																}
																forker={props.forker}
																forkDisabled={props.forkDisabled}
																shell={props.shell}
																readProjectImage={props.readProjectImage}
																onFileLink={handleFileLink}
																availableHeight={viewport.availableHeight}
															/>
														);
													}}
												</View>

												{/* Bottom composer region, lifted smoothly above soft keyboard */}
												<View
													testID="mobile-composer-region"
													class="relative z-20 -mt-4 w-full shrink-0"
													style={{ paddingBottom: composerBottomPadding() }}
												>
													<ConversationColumn class="relative">
														{renderConnectionNotice}
														{renderBackgroundExtensionNotice}
														{() => {
															const loaded = cacheKeepAlivePanel.module();
															if (!loaded || loaded === "failed") return null;
															const { CacheKeepAliveNotice } = loaded;
															return untracked(() => (
																<Each
																	of={cacheNoticeSessions()}
																	key={(sessionKey) =>
																		`mobile-cache-keep-alive:${sessionKey}`
																	}
																>
																	{(sessionKey) => (
																		<CacheKeepAliveNotice
																			touch
																			status={() =>
																				cacheKeepAliveStatusFor(sessionKey())
																			}
																			onPause={
																				props.onPauseCacheKeepAlive
																					? () => {
																							props.onPauseCacheKeepAlive?.(
																								sessionKey(),
																							);
																						}
																					: undefined
																			}
																		/>
																	)}
																</Each>
															));
														}}
														{() => {
															const sessionKey = chatSessionKey();
															return sessionKey === null ? null : (
																<ChatTodoCapsule
																	sessionKey={sessionKey}
																	transcript={chat.state}
																	running={() => composer.running()}
																/>
															);
														}}
														{() => {
															if (!props.queue) return null;
															const loaded = pendingQueuePanel.module();
															if (!loaded || loaded === "failed") return null;
															const { ChatPendingQueue } = loaded;
															const queue = props.queue;
															return untracked(() => (
																<ChatPendingQueue
																	queue={queue}
																	composer={composer}
																	sessionKey={chatSessionKey}
																	disabled={() =>
																		props.connectionState() !== "connected"
																	}
																	touch
																	availableHeight={viewport.availableHeight}
																/>
															));
														}}
														{props.extensionUi ? (
															<ChatExtensionNotifications
																ui={props.extensionUi}
																sessionKey={chatSessionKey}
																touch
															/>
														) : null}
														{() => {
															if (!props.extensionUi) return null;
															const loaded = extensionPromptPanel.module();
															if (!loaded || loaded === "failed") return null;
															const { ChatExtensionPrompt } = loaded;
															const extensionUi = props.extensionUi;
															return untracked(() => (
																<ChatExtensionPrompt
																	ui={extensionUi}
																	sessionKey={chatSessionKey}
																	availableHeight={viewport.availableHeight}
																	inputFontSize={() =>
																		webInputFontSize(token("pilo-ui-text-sm"))
																	}
																	disabled={() =>
																		props.connectionState() !== "connected"
																	}
																/>
															));
														}}
														<MobileTextareaComposer
															store={composer}
															assistance={assistance}
															assistanceActive={assistanceActive}
															sendShortcut={() =>
																store.state().preferences?.values
																	.sendMessageShortcut
															}
															runConfig={runConfigProps}
														/>
													</ConversationColumn>
												</View>
											</View>
										);
									}}
									{workspaceClient && terminals ? (
										<View
											class="absolute inset-0 z-30 min-h-0 bg-background"
											style={{
												visibility: workspaceShowing() ? "visible" : "hidden",
												pointerEvents: workspaceShowing() ? "auto" : "none",
												paddingBottom: composerBottomPadding(),
											}}
										>
											<View class="shrink-0 flex-row items-center justify-between border-b border-border px-1.5">
												<Button
													testID="mobile-workspace-back"
													variant="ghost"
													size="icon"
													class="size-11"
													accessibilityLabel={t("app.newChat")}
													onPress={showChat}
												>
													<Icon name="ArrowLeft" size={16} />
												</Button>
												<Text class="min-w-0 flex-1 truncate text-sm text-foreground">
													{() =>
														activeFile()?.file.path ??
														(activeTerminal()
															? t("terminal.show")
															: t("file.viewChanges"))
													}
												</Text>
												<Button
													testID="mobile-workspace-close"
													variant="ghost"
													size="icon"
													class="size-11"
													accessibilityLabel={t("common.close")}
													onPress={() => {
														const tab = activeTerminal();
														const file = activeFile();
														const git = activeGit();
														if (tab) terminals.close(tab.id);
														else if (file)
															workspace.closeFile(
																file.projectId,
																file.file.path,
															);
														else if (git) workspace.closeGit(git);
														showChat();
													}}
												>
													<Icon name="X" size={16} />
												</Button>
											</View>
											<View class="relative min-h-0 flex-1">
												{() => {
													const loaded = terminalPanel.module();
													if (!loaded || loaded === "failed") return null;
													const { TerminalLayer } = loaded;
													return (
														<TerminalLayer
															terminals={terminals}
															shown={() => activeTerminal()?.id ?? null}
															preferences={() =>
																store.state().preferences?.values
															}
														/>
													);
												}}
												{() => {
													const loaded = gitPanel.module();
													if (!loaded || loaded === "failed") return null;
													const { GitWorkspaceLayer } = loaded;
													return (
														<GitWorkspaceLayer
															workspace={workspace}
															activeProjectId={activeGit}
															git={workspaceClient}
															preferences={() =>
																store.state().preferences?.values
															}
															canOpenFile={() => canPreview()}
															onOpenFile={(path) =>
																openToolFilePath(fileOpenContext, path)
															}
														/>
													);
												}}
												{() => {
													const loaded = filePanel.module();
													if (!loaded || loaded === "failed") return null;
													const { FilePreviewLayer } = loaded;
													return (
														<FilePreviewLayer
															workspace={workspace}
															active={activeFile}
															projectFor={(id) =>
																store
																	.state()
																	.projects.find((entry) => entry.id === id) ??
																null
															}
															preferences={() =>
																store.state().preferences?.values
															}
															readProjectImage={props.readProjectImage}
															onFileLink={handleFileLink}
														/>
													);
												}}
												{() => {
													const panel = selectedPanel();
													if (!panel) return null;
													const loaded = panel.module();
													if (loaded && loaded !== "failed") return null;
													return (
														<View class="flex-1 items-center justify-center p-6">
															{loaded === "failed" ? (
																<ErrorState
																	title={() => t("common.loadFailed")}
																	onRetry={panel.load}
																	retryLabel={() => t("common.retry")}
																/>
															) : (
																<Spinner
																	accessibilityLabel={t("common.loading")}
																/>
															)}
														</View>
													);
												}}
											</View>
										</View>
									) : null}
								</View>
							</View>

							{() => {
								const loaded = drawerPanel.module();
								if (!loaded || loaded === "failed") return null;
								const { MobileDrawer } = loaded;
								return untracked(() => (
									<MobileDrawer
										store={store}
										open={drawerOpen}
										onOpenChange={(open) => {
											if (!open) drawerDragVelocity.set(0);
											drawerOpen.set(open);
										}}
										dragProgress={drawerDragProgress}
										dragVelocity={drawerDragVelocity}
										connectionState={props.connectionState}
										colorScheme={webColorScheme.preference}
										onColorSchemeChange={webColorScheme.setPreference}
										fontScale={webFontScale.preference}
										onFontScaleChange={webFontScale.setPreference}
										onReconnect={props.onReconnect}
										onSignOut={props.onSignOut}
										onRenameSession={openRenameDialog}
										onOpenSearch={openSearch}
										onSelectChat={showChat}
										onNewChat={newChat}
										onDefaultWorkspaceShown={props.onDefaultWorkspaceShown}
									/>
								));
							}}

							{() => {
								const loaded = searchModule();
								if (!loaded) return null;
								const { CommandPalette } = loaded;
								return (
									<CommandPalette
										open={searchOpen}
										touch
										store={store}
										shortcuts={() => ({})}
										searchSessions={props.searchSessions}
										onClose={() => searchOpen.set(false)}
									/>
								);
							}}

							{() => {
								const loaded = imageLightboxPanel.module();
								if (!loaded || loaded === "failed") return null;
								const { ChatImageLightbox } = loaded;
								return (
									<ChatImageLightbox
										image={previewImage}
										onClose={() => previewImage.set(null)}
										openExternal={props.shell?.openExternal}
										onSaveImage={props.shell?.saveImage}
									/>
								);
							}}
							{() => {
								const target = renamingSession();
								if (!target) return null;
								const loaded = sessionDialogsPanel.module();
								if (!loaded || loaded === "failed") return null;
								const { MobileRenameSessionDialog } = loaded;
								return untracked(() => (
									<MobileRenameSessionDialog
										renameValue={renameValue}
										renaming={renaming}
										onChangeValue={(value) => renameValue.set(value)}
										onSubmit={submitRename}
										onClose={() => renamingSession.set(null)}
									/>
								));
							}}
							{() => {
								if (!confirmingHeaderDelete()) return null;
								const currentProject = project();
								const path = openSessionPath();
								if (!currentProject || !path) return null;
								const loaded = sessionDialogsPanel.module();
								if (!loaded || loaded === "failed") return null;
								const { MobileDeleteSessionDialog } = loaded;
								return untracked(() => (
									<MobileDeleteSessionDialog
										store={store}
										toasts={toasts}
										projectId={currentProject.id}
										sessionPath={path}
										headerTitle={headerTitle}
										running={() => composer.running()}
										onClose={() => confirmingHeaderDelete.set(false)}
									/>
								));
							}}
							<AppToastStack
								toasts={toasts}
								touch
								topInset={viewport.safeAreaTop}
							/>
						</View>
					</ChatReadingFont.Provider>
				</ConversationColumnLayout.Provider>
			</ChatMediaActions.Provider>
		</AppToaster.Provider>
	);
}

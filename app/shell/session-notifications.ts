import { effect, lifecycle, signal, untracked } from "@pilo-reactive";

import type { PiloClientEvent } from "@shared/api/pilo-client";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import {
	runtimeSessionIdFromKey,
	runtimeSessionPathKey,
} from "@shared/chat/chat-session-runtime-model";
import { LOCAL_HOST_ID } from "@shared/host-id";
import type { HostClient } from "@shared/api/host-client";
import type { ChatExtensionUi } from "../chat/chat-extension-prompt";
import {
	indexedDraftSession,
	isDraftSessionId,
	isTemporarySessionId,
} from "../state/app-state";
import type { AppStore } from "../state/app-store";
import {
	defaultDesktopNotifications,
	type DesktopNotificationsApi,
} from "./desktop-notifications";
import type { DesktopWindowShell } from "./desktop-shell";
import { t } from "../state/i18n";

const SESSION_PREFIX = "pilo-session:";
const PROMPT_PREFIX = "pilo-prompt:";

function sessionNotificationName(
	session: SessionIndexEntry | undefined,
	pendingTitle: string | undefined,
) {
	const raw =
		session?.titleOverride ??
		session?.name ??
		session?.firstUserMessagePreview ??
		pendingTitle;
	return raw?.replace(/\s+/g, " ").trim() || null;
}

function decodeTarget(id: string) {
	const prompt = id.startsWith(PROMPT_PREFIX);
	const prefix = prompt ? PROMPT_PREFIX : SESSION_PREFIX;
	if (!id.startsWith(prefix)) return null;
	try {
		const target: unknown = JSON.parse(id.slice(prefix.length));
		if (
			!Array.isArray(target) ||
			(target.length !== 3 && (prompt || target.length !== 2))
		)
			return null;
		const [hostId, projectId, locator]: unknown[] =
			target.length === 2 ? [LOCAL_HOST_ID, ...target] : target;
		if (
			typeof hostId !== "string" ||
			!hostId ||
			typeof projectId !== "string" ||
			!projectId ||
			typeof locator !== "string" ||
			!locator
		)
			return null;
		return prompt
			? { kind: "prompt" as const, hostId, projectId, sessionKey: locator }
			: { kind: "saved" as const, hostId, projectId, sessionPath: locator };
	} catch {
		return null;
	}
}

export function connectSessionNotifications(
	client: Pick<HostClient, "chatState"> &
		Partial<Pick<HostClient, "listCachedSessions" | "listSessions">>,
	store: AppStore,
	desktop: Pick<DesktopWindowShell, "show" | "isQuitting">,
	notifications: DesktopNotificationsApi = defaultDesktopNotifications(),
	options?: {
		hostId?: string;
		isHostHiddenInHome?: () => boolean;
		/** 当用户前台正停留在目标会话聊天视图时返回 true，以静默抑制打扰通知。 */
		isViewingSession?: (projectId: string, sessionPath: string) => boolean;
		extensionUi?: Pick<ChatExtensionUi, "hasPending" | "isPendingRequest">;
		isViewingPrompt?: (projectId: string, sessionKey: string) => boolean;
		/** Brings this Host to the front before the pressed notification opens its chat. */
		onActivate?: () => void;
		onSelectTarget?: (projectId: string) => void;
	},
) {
	const hostId = options?.hostId ?? LOCAL_HOST_ID;
	const requested = signal<ReturnType<typeof decodeTarget>>(null);
	let loading: ReturnType<typeof decodeTarget> = null;
	let disposed = false;
	const unbindPress = notifications.onPress(({ id }) => {
		const target = decodeTarget(id);
		if (!target || target.hostId !== hostId || desktop.isQuitting()) return;
		options?.onActivate?.();
		desktop.show();
		requested.set(target);
	});
	effect(() => {
		const target = requested();
		if (!target || desktop.isQuitting()) return;
		const state = store.state();
		if (state.status.type !== "ready") return;
		const { projectId } = target;
		if (!state.projects.some((project) => project.id === projectId)) {
			untracked(() => requested.set(null));
			return;
		}
		const index = state.sessionIndexes[projectId];
		const sessionId =
			target.kind === "prompt"
				? runtimeSessionIdFromKey(target.sessionKey, projectId)
				: null;
		// 命中已有索引直接秒跳，无需等待全量重扫。
		let session: SessionIndexEntry | undefined;
		if (index?.status === "loaded") {
			if (target.kind === "prompt") {
				session =
					indexedDraftSession(state, projectId, target.sessionKey) ??
					index.sessions.find((entry) => entry.piSessionId === sessionId);
			} else {
				const pathKey = runtimeSessionPathKey(target.sessionPath);
				session = index.sessions.find(
					(entry) => runtimeSessionPathKey(entry.sessionPath) === pathKey,
				);
			}
		}
		const openDraft =
			target.kind === "prompt" &&
			sessionId &&
			(isDraftSessionId(sessionId) || isTemporarySessionId(sessionId)) &&
			options?.extensionUi?.hasPending(target.sessionKey);
		if (session || openDraft) {
			const sessionPath = session?.sessionPath;
			loading = null;
			untracked(() => {
				requested.set(null);
				options?.onSelectTarget?.(projectId);
				if (sessionPath) store.selectSession(projectId, sessionPath);
				else if (sessionId) store.selectDraft(projectId, sessionId);
			});
			return;
		}
		if (loading !== target) {
			loading = target;
			untracked(() => void store.loadSessions(projectId));
			return;
		}
		// Another index refresh can supersede our load. Wait for its result too.
		if (index?.status !== "loading") untracked(() => requested.set(null));
	});

	const canNotify = (projectId: string) => {
		const { preferences, projects, status } = store.state();
		return (
			!disposed &&
			!desktop.isQuitting() &&
			preferences?.values.desktopNotifications &&
			!options?.isHostHiddenInHome?.() &&
			// Do not reject a notification based on an about-to-change catalog.
			(store.pendingProjectRefresh !== undefined ||
				(status.type === "ready" &&
					projects.some(
						(project) =>
							project.id === projectId &&
							project.connection.shownInHome !== false,
					)))
		);
	};
	const waitForProjectRefresh = async () => {
		for (
			let refresh = store.pendingProjectRefresh;
			refresh;
			refresh = store.pendingProjectRefresh
		) {
			// oxlint-disable-next-line no-await-in-loop -- A newer catalog refresh can supersede this one.
			await refresh;
		}
	};
	const notify = async (event: PiloClientEvent) => {
		if (event.type === "extension_ui_request") {
			const { projectId, sessionKey } = event;
			const extensionUi = options?.extensionUi;
			if (
				!projectId ||
				!sessionKey ||
				!canNotify(projectId) ||
				!extensionUi?.isPendingRequest(event)
			)
				return;
			if (store.pendingProjectRefresh) {
				await waitForProjectRefresh();
				if (!canNotify(projectId) || !extensionUi.isPendingRequest(event))
					return;
			}
			if (
				lifecycle() === "active" &&
				options?.isViewingPrompt?.(projectId, sessionKey)
			)
				return;
			await notifications.show({
				id: PROMPT_PREFIX + JSON.stringify([hostId, projectId, sessionKey]),
				title: t("notifications.inputRequired"),
				body: t("notifications.inputRequiredBody"),
				waitForClick: true,
			});
			return;
		}
		if (
			event.type !== "assistant_message_end" ||
			event.stopReason === "aborted"
		)
			return;
		const { projectId, sessionKey } = event;
		if (!projectId || !sessionKey || !canNotify(projectId)) return;
		const held = store
			.state()
			.chatSessions.find(
				(chat) =>
					chat.sessionKey === sessionKey && chat.projectId === projectId,
			);
		const chat = held?.sessionPath ? held : await client.chatState(sessionKey);
		const sessionPath = chat?.sessionPath;
		if (chat?.projectId !== projectId || !sessionPath || !canNotify(projectId))
			return;
		const pathKey = runtimeSessionPathKey(sessionPath);
		// 前台且正停留在目标会话聊天视图时不弹出打扰用户的系统通知。
		const isViewing = () => {
			if (lifecycle() !== "active") return false;
			if (options?.isViewingSession)
				return options.isViewingSession(projectId, sessionPath);
			const open = store.state().navigation.session;
			return (
				open?.projectId === projectId &&
				!!open.sessionPath &&
				runtimeSessionPathKey(open.sessionPath) === pathKey
			);
		};
		if (isViewing()) return;
		const findSession = (entries?: readonly SessionIndexEntry[]) =>
			entries?.find(
				(entry) => runtimeSessionPathKey(entry.sessionPath) === pathKey,
			);
		const resolveName = (entry: SessionIndexEntry | undefined) =>
			sessionNotificationName(
				entry,
				store.state().pendingDrafts.get(sessionKey)?.title,
			);
		let session = findSession(
			store.state().sessionIndexes[projectId]?.sessions,
		);
		let name = resolveName(session);
		if (!name && client.listCachedSessions) {
			const cached = await client
				.listCachedSessions(projectId)
				.catch(() => undefined);
			session = findSession(cached) ?? session;
			name = resolveName(session);
		}
		if (!name && client.listSessions) {
			const scanned = await client
				.listSessions(projectId)
				.catch(() => undefined);
			session = findSession(scanned) ?? session;
			name = resolveName(session);
		}
		if (store.pendingProjectRefresh) await waitForProjectRefresh();
		if (!canNotify(projectId) || isViewing()) return;
		const failed =
			event.stopReason === "error" || Boolean(event.errorMessage?.trim());
		const label = t(failed ? "notifications.error" : "notifications.completed");
		const id =
			SESSION_PREFIX + JSON.stringify([hostId, projectId, sessionPath]);
		await notifications.show({
			id,
			title: name
				? `${Array.from(name).slice(0, 100).join("")} · ${label}`
				: t(
						failed
							? "notifications.agentFailed"
							: "notifications.agentCompleted",
					),
			body: t(
				failed ? "notifications.errorBody" : "notifications.completedBody",
			),
			waitForClick: true,
		});
	};
	/** Stops following notification presses: the Host's session closed. */
	const dispose = () => {
		disposed = true;
		unbindPress();
		requested.set(null);
	};
	return Object.assign(notify, { dispose });
}

export type SessionNotifier = ReturnType<typeof connectSessionNotifications>;

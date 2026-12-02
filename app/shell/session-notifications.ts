import { effect, lifecycle, signal, untracked } from "nsh";

import type { PiloClientEvent } from "@shared/api/pilo-client";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import { runtimeSessionPathKey } from "@shared/chat/chat-session-runtime-model";
import { LOCAL_HOST_ID } from "@shared/host-id";
import type { HostClient } from "@shared/api/host-client";
import type { AppStore } from "../state/app-store";
import {
	defaultDesktopNotifications,
	type DesktopNotificationsApi,
} from "./desktop-notifications";
import type { DesktopWindowShell } from "./desktop-shell";
import { t } from "./i18n";

const SESSION_PREFIX = "pilo-session:";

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
	if (!id.startsWith(SESSION_PREFIX)) return null;
	try {
		const target: unknown = JSON.parse(id.slice(SESSION_PREFIX.length));
		if (!Array.isArray(target) || (target.length !== 2 && target.length !== 3))
			return null;
		const [hostId, projectId, sessionPath]: unknown[] =
			target.length === 2 ? [LOCAL_HOST_ID, ...target] : target;
		return typeof hostId === "string" &&
			hostId &&
			typeof projectId === "string" &&
			projectId &&
			typeof sessionPath === "string" &&
			sessionPath
			? { hostId, projectId, sessionPath }
			: null;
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
		const { projectId, sessionPath } = target;
		if (!state.projects.some((project) => project.id === projectId)) {
			requested.set(null);
			return;
		}
		const pathKey = runtimeSessionPathKey(sessionPath);
		const index = state.sessionIndexes[projectId];
		// 命中已有索引直接秒跳，无需等待全量重扫。
		if (index?.status === "loaded") {
			const cached = index.sessions.find(
				(entry) => runtimeSessionPathKey(entry.sessionPath) === pathKey,
			);
			if (cached) {
				requested.set(null);
				loading = null;
				untracked(() => {
					options?.onSelectTarget?.(projectId);
					store.selectSession(projectId, cached.sessionPath);
				});
				return;
			}
		}
		if (loading !== target) {
			loading = target;
			untracked(() => void store.loadSessions(projectId));
			return;
		}
		// Another index refresh can supersede our load. Wait for its result too.
		if (index?.status === "loading") return;
		requested.set(null);
		if (index?.status !== "loaded") return;
		const session = index.sessions.find(
			(entry) => runtimeSessionPathKey(entry.sessionPath) === pathKey,
		);
		if (session) {
			untracked(() => {
				options?.onSelectTarget?.(projectId);
				store.selectSession(projectId, session.sessionPath);
			});
		}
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
	const notify = async (event: PiloClientEvent) => {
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
		for (
			let refresh = store.pendingProjectRefresh;
			refresh;
			refresh = store.pendingProjectRefresh
		) {
			// oxlint-disable-next-line no-await-in-loop -- A newer catalog refresh can supersede this one.
			await refresh;
		}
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

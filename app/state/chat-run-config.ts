import { type Accessor, batch, signal } from "@pilo-reactive";

import type { RunConfig, RunConfigPartial } from "@shared/api/host-methods";
import type { SessionStreamMessage } from "@shared/api/host-transport-support";
import type { PersistedComposerSendMode } from "@shared/chat/send-mode";
import type {
	PiAgentState,
	PiModel,
	PiSessionStats,
	PiThinkingLevel,
} from "@shared/api/pi-runtime-types";
import { PI_THINKING_LEVELS } from "@shared/api/pi-runtime-types";
import type { SessionHistory } from "@shared/api/sessions-types";
import type { ChatSessionRuntimeState } from "@shared/chat/session-stats";
import {
	chatRpcMessageContextTokens,
	chatRpcRenamesSession,
} from "@shared/chat/chat-session-runtime-model";
import { mergeSessionStats } from "@shared/chat/session-stats";
import { finiteNumber } from "@shared/format-numbers";
import {
	findMatchingPiModel,
	getNextPiScopeModel,
	getPiModelThinkingLevels,
	getProjectScopeModels,
	getProjectScopeModelThinkingLevel,
	isPiScopeCatalogResolved,
	resolveEffectivePiThinkingLevel,
} from "@shared/pi-model-selection";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import { requestPiRpcReply, type PiCommandClient } from "../client/chat-rpc";
import type { HostClient } from "@shared/api/host-client";
import type { ChatTranscriptTarget } from "./chat-transcript-store";
import type { ModelCatalogState } from "./model-catalog";

export type SessionHistoryMetadata = Pick<
	SessionHistory,
	"model" | "thinkingLevel" | "name" | "headerMissing" | "stats"
>;

export type ChatRunConfigClient = PiCommandClient &
	Pick<
		HostClient,
		"chatState" | "loadHistory" | "getRunConfig" | "setRunConfig"
	> &
	Partial<Pick<HostClient, "subscribeSession" | "syncSession">>;

export type ChatRunConfigOptions = {
	/** A catalog preview for a fresh session before Pi initializes. */
	initialModel?: PiModel;
	initialThinkingLevel?: PiThinkingLevel;
	/** A brand-new draft with no running Pi or saved history; ready immediately. */
	freshDraft?: boolean;
	/** Skip a separate `loadHistory` call when the transcript store supplies history metadata. */
	skipHistoryLoad?: boolean;
};

export type ChatRunConfigState = {
	sessionKey: string;
	projectId: string;
	sessionPath?: string;
	model: PiModel | null;
	thinkingLevel: PiThinkingLevel | null;
	thinkingLevels: PiThinkingLevel[];
	/** Whether the Host has an explicit intent for each field. */
	modelDirty: boolean;
	thinkingDirty: boolean;
	/** Session overlay: name, token/cost and context usage. */
	session: ChatSessionRuntimeState | null;
	/** The saved session's header has no metadata. */
	headerMissing: boolean;
	changing: boolean;
	/** The first config read for this chat finished (or Pi was unreachable). */
	ready: boolean;
	error: string | null;
};

const RPC_TIMEOUT_MS = 10_000;

/** Projects the Host's selection alongside read-only Pi and history metadata. */
export class ChatRunConfigStore {
	private readonly current = signal<ChatRunConfigState | null>(null);
	readonly state: Accessor<ChatRunConfigState | null> = this.current;

	private readonly client: ChatRunConfigClient;
	private readonly catalog: Accessor<ModelCatalogState | null>;
	private readonly defaultThinkingLevel: Accessor<PiThinkingLevel | null>;
	private disconnect: (() => void) | undefined;
	private unsubscribeSession: (() => void) | undefined;
	private opens = 0;
	private requests = 0;
	private statsRequests = 0;
	private compactedContextTokens: number | undefined;
	private config: RunConfig | null = null;
	private syncing: { through: number } | null = null;
	private revision = 0;
	private streamVersion = 0;
	private patchVersion = 0;
	readonly sendMode = signal<PersistedComposerSendMode>("steer");

	constructor(
		client: ChatRunConfigClient,
		catalog: Accessor<ModelCatalogState | null>,
		defaultThinkingLevel: Accessor<PiThinkingLevel | null> = () => null,
	) {
		this.client = client;
		this.catalog = catalog;
		this.defaultThinkingLevel = defaultThinkingLevel;
	}

	/** Opens the chat's configuration and subscribes to its session events. */
	async open(
		target: ChatTranscriptTarget,
		options: ChatRunConfigOptions = {},
	): Promise<void> {
		const open = batch(() => {
			this.close();
			const model = options.initialModel ?? null;
			this.current.set({
				sessionKey: target.sessionKey,
				projectId: target.projectId,
				sessionPath: target.sessionPath ?? undefined,
				model,
				thinkingLevel: options.initialThinkingLevel ?? null,
				thinkingLevels: [...getPiModelThinkingLevels(model)],
				modelDirty: false,
				thinkingDirty: false,
				session: null,
				headerMissing: false,
				changing: false,
				ready: options.freshDraft === true,
				error: null,
			});
			return this.opens;
		});
		const disconnect = await this.client.connectEvents({
			onMessage: (message) => {
				if (open !== this.opens) return;
				if (
					message.type === "resyncRequired" ||
					(message.type === "events" && message.sessionResync)
				) {
					void this.readConfig(target.sessionKey, open);
				}
				if (message.type !== "events") return;
				for (const patch of message.sessionPatches ?? []) {
					if (
						patch.sessionKey !== target.sessionKey ||
						patch.kind !== "run_config"
					)
						continue;
					if (patch.version <= this.patchVersion) continue;
					if (patch.truncated) {
						void this.readConfig(target.sessionKey, open);
					} else {
						this.receivePatch(patch.version, patch.body);
					}
				}
				let refreshStats = false;
				for (const event of message.events) {
					if (
						event.sessionKey === target.sessionKey &&
						this.applyEvent(event)
					) {
						refreshStats = true;
					}
				}
				if (refreshStats) void this.refreshStats();
			},
			onStatus: () => undefined,
		});
		if (open !== this.opens) {
			disconnect();
			return;
		}
		this.disconnect = disconnect;
		this.unsubscribeSession = this.client.subscribeSession?.(
			target.sessionKey,
			this.streamVersion,
			(message) => this.receiveSessionMessage(target.sessionKey, open, message),
		);
		if (target.sessionPath && !options.skipHistoryLoad) {
			void this.applyHistoryMetadata(open, target);
		}
		await Promise.all([
			this.readConfig(target.sessionKey, open),
			this.refresh(),
		]);
	}

	private async readConfig(key: string, open: number) {
		const revision = this.revision;
		const config = await this.client.getRunConfig(key).catch(() => null);
		if (config && open === this.opens && revision === this.revision) {
			this.applyConfig(config);
		}
	}

	private receiveSessionMessage(
		key: string,
		open: number,
		message: SessionStreamMessage,
	) {
		if (open !== this.opens || message.sessionKey !== key) return;
		if (message.type === "session.error") {
			void this.resyncSession(key, open);
		} else if (message.type === "session.snapshot") {
			this.streamVersion = Math.max(this.streamVersion, message.version);
			this.receivePatch(message.version, message.state.run_config);
		} else if (message.version > this.streamVersion) {
			if (message.truncated || message.version > this.streamVersion + 1) {
				void this.resyncSession(
					key,
					open,
					this.streamVersion,
					message.truncated ? message.version : message.version - 1,
				);
			}
			this.streamVersion = message.version;
			// A full RunConfig body supersedes missing patches, even if recovery fails.
			if (message.kind === "run_config" && !message.truncated) {
				this.receivePatch(message.version, message.body);
			}
		}
	}

	private async resyncSession(
		key: string,
		open: number,
		since = this.streamVersion,
		through = since,
	) {
		if (!this.client.syncSession) return;
		if (this.syncing) {
			this.syncing.through = Math.max(this.syncing.through, through);
			return;
		}
		const sync = { through: since };
		this.syncing = sync;
		let covered = since;
		try {
			const reply = await this.client.syncSession(key, since);
			if (open !== this.opens) return;
			if (reply.type === "session.snapshot") {
				const { version, state } = reply.snapshot;
				covered = version;
				this.streamVersion = Math.max(this.streamVersion, version);
				this.receivePatch(version, state.run_config);
			} else {
				for (const patch of reply.patches) {
					covered = Math.max(covered, patch.version);
					this.streamVersion = Math.max(this.streamVersion, patch.version);
					if (patch.kind === "run_config" && !patch.truncated) {
						this.receivePatch(patch.version, patch.body);
					}
				}
			}
		} catch {
			// A failed catch-up does not interrupt the live subscription.
		} finally {
			if (open === this.opens) {
				this.syncing = null;
				if (sync.through > Math.max(since, covered)) {
					void this.resyncSession(key, open, covered);
				}
			}
		}
	}

	private receivePatch(version: number, body: unknown) {
		if (!body || version <= this.patchVersion) return;
		this.patchVersion = version;
		this.applyConfig(body as RunConfig);
	}

	private applyConfig(config: RunConfig) {
		const state = this.current();
		if (!state || config.desired.version < (this.config?.desired.version ?? 0))
			return;
		this.revision++;
		this.config = config;
		const { model: selected, thinking, sendMode } = config.desired;
		this.sendMode.set(sendMode);
		const model = selected
			? (findMatchingPiModel(this.catalogModels(state.projectId), selected) ??
				(state.model?.id === selected.id &&
				state.model.provider === selected.provider
					? state.model
					: {
							...selected,
							name: selected.id,
							reasoning: thinking !== "off" && thinking !== null,
						}))
			: state.model;
		this.update({
			model,
			modelDirty: selected !== null,
			thinkingLevel: thinking ?? state.thinkingLevel,
			thinkingDirty: thinking !== null,
			thinkingLevels: [...getPiModelThinkingLevels(model)],
			changing: false,
			error: config.error,
		});
	}

	/** Updates the display preview only; the Host uses its stored project scope. */
	adoptInitial(model: PiModel | null, level: PiThinkingLevel | null): void {
		const state = this.current();
		if (!state || state.session?.sessionId || state.modelDirty) return;
		this.update({
			model,
			thinkingLevel: state.thinkingDirty ? state.thinkingLevel : level,
			thinkingLevels: [...getPiModelThinkingLevels(model)],
		});
	}

	/** Enriches a saved chat's model when its project catalog arrives. */
	enrichSavedModel(): void {
		const state = this.current();
		if (!state?.sessionPath || !state.model || state.session?.sessionId) return;
		const model = findMatchingPiModel(
			this.catalogModels(state.projectId),
			state.model,
		);
		if (!model || model === state.model) return;
		this.update({
			model,
			thinkingLevels: [...getPiModelThinkingLevels(model)],
		});
	}

	/**
	 * The open new chat now has the file Pi saves it to. It is the same chat:
	 * the selection and a write of it in flight are kept, and Pi is started
	 * on that file from now on.
	 */
	adoptSessionPath(sessionPath: string): void {
		if (this.current()) this.update({ sessionPath });
	}

	close(): void {
		this.opens += 1;
		this.disconnect?.();
		this.disconnect = undefined;
		this.unsubscribeSession?.();
		this.unsubscribeSession = undefined;
		this.syncing = null;
		this.compactedContextTokens = undefined;
		this.config = null;
		this.streamVersion = 0;
		this.patchVersion = 0;
		this.sendMode.set("steer");
		this.current.set(null);
	}

	/** Applies metadata from an already loaded history without a second read. */
	applyHistory(history: SessionHistoryMetadata, sessionKey?: string): void {
		const current = this.current();
		if (
			!current ||
			(sessionKey !== undefined && current.sessionKey !== sessionKey)
		)
			return;
		let historicalModel: PiModel | null = null;
		if (history.model) {
			historicalModel = findMatchingPiModel(
				this.catalogModels(current.projectId),
				history.model,
			) ?? {
				provider: history.model.provider,
				id: history.model.id,
				name: history.model.id,
				reasoning: false,
			};
		}
		const stats = history.stats;
		const previous = current.session;
		const live = Boolean(previous?.sessionId);
		this.update({
			headerMissing: history.headerMissing ?? false,
			session: {
				...previous,
				name: live
					? (previous?.name ?? history.name ?? undefined)
					: (history.name ?? previous?.name ?? undefined),
				tokens: live
					? (previous?.tokens ?? stats?.tokens)
					: (stats?.tokens ?? previous?.tokens),
				cost: live
					? (previous?.cost ?? stats?.cost)
					: (stats?.cost ?? previous?.cost),
				contextTokens:
					live || previous?.contextStale !== undefined
						? (previous?.contextTokens ?? stats?.contextTokens)
						: (stats?.contextTokens ?? previous?.contextTokens),
			},
			...(!current.modelDirty &&
			(!current.changing || !current.model) &&
			!live &&
			historicalModel
				? {
						model: historicalModel,
						thinkingLevels: [...getPiModelThinkingLevels(historicalModel)],
					}
				: {}),
			...(!current.thinkingDirty &&
			(!current.changing || !current.thinkingLevel) &&
			!live &&
			history.thinkingLevel &&
			PI_THINKING_LEVELS.includes(history.thinkingLevel as PiThinkingLevel)
				? { thinkingLevel: history.thinkingLevel as PiThinkingLevel }
				: {}),
		});
	}

	/** A saved session's model, thinking and stats seed the selection. */
	private async applyHistoryMetadata(
		open: number,
		target: ChatTranscriptTarget,
	): Promise<void> {
		if (!target.sessionPath) return;
		const result = await this.client
			.loadHistory(target.projectId, target.sessionPath, {
				// An empty event window still includes the header and stats.
				startMessage: Number.MAX_SAFE_INTEGER,
				messageLimit: 1,
				includeMessageIndex: false,
			})
			.catch(() => null);
		if (!result || open !== this.opens) return;
		this.applyHistory(result.history, target.sessionKey);
	}

	private catalogModels(projectId: string): readonly PiModel[] {
		const catalog = this.catalog()?.catalog;
		return catalog?.projectId === projectId ? catalog.models : [];
	}

	/** Whether the catalog knows every model's Scope membership. */
	get catalogReady(): boolean {
		const state = this.catalog();
		if (
			!state?.catalog ||
			!state.scope ||
			state.catalog.projectId !== this.current()?.projectId
		)
			return false;
		return (
			state.scope.models !== null ||
			(!state.provisional && isPiScopeCatalogResolved(state.catalog.models))
		);
	}

	/** The Scope's effective model list, empty until the catalog is ready. */
	get scopeModels(): readonly PiModel[] {
		const state = this.catalog();
		if (!this.catalogReady || !state?.catalog) return [];
		return getProjectScopeModels(state.catalog.models, state.scope);
	}

	/**
	 * Re-reads Pi's state and stats and merges them. A dirty selection is
	 * pushed to a running Pi; otherwise the live values are adopted.
	 */
	async refresh(): Promise<void> {
		const state = this.current();
		if (!state) return;
		const open = this.opens;
		const { sessionKey } = state;
		const request = ++this.requests;
		const runtime = await this.client
			.chatState(state.sessionKey)
			.catch(() => null);
		if (request !== this.requests || open !== this.opens) return;
		if (!runtime || runtime.snapshot.state !== "running") {
			this.update({ ready: true });
			return;
		}
		const agentState = await this.rpc<PiAgentState>(sessionKey, {
			type: "get_state",
		});
		if (request !== this.requests || open !== this.opens) return;
		if (!agentState) {
			this.update({ ready: true });
			return;
		}
		const current = this.current();
		if (!current) return;
		// Pi's identity and title are usable before the slower stats requests finish.
		const patch: Partial<ChatRunConfigState> = {
			ready: true,
			session: {
				...current.session,
				sessionId: agentState.sessionId,
				sessionPath: agentState.sessionFile,
				name: agentState.sessionName,
			},
		};
		if (!current.modelDirty) {
			patch.model = agentState.model ?? null;
			patch.thinkingLevels = [...getPiModelThinkingLevels(agentState.model)];
		}
		if (!current.thinkingDirty) patch.thinkingLevel = agentState.thinkingLevel;
		this.update(patch);
		const [, thinking] = await Promise.all([
			this.refreshStats(),
			current.modelDirty
				? undefined
				: this.rpc<{ levels: PiThinkingLevel[] }>(sessionKey, {
						type: "get_available_thinking_levels",
					}),
		]);
		if (
			request === this.requests &&
			open === this.opens &&
			thinking?.levels &&
			!this.current()?.modelDirty &&
			!this.current()?.changing
		) {
			this.update({ thinkingLevels: thinking.levels });
		}
	}

	/** Returns true when the batch needs to re-read Pi's session projection. */
	private applyEvent(event: PiloClientEvent): boolean {
		switch (event.type) {
			case "compaction_end": {
				if (!event.aborted && event.result) {
					const estimate = finiteNumber(event.result.estimatedTokensAfter);
					this.compactedContextTokens =
						estimate !== undefined && estimate >= 0 ? estimate : undefined;
					if (this.compactedContextTokens !== undefined) {
						this.update({
							session: {
								...this.current()?.session,
								contextTokens: this.compactedContextTokens,
								contextPercent: null,
								contextStale: false,
							},
						});
					}
				}
				return true;
			}
			case "pi_reattached":
				void this.refresh();
				break;
			case "process_state":
				if (event.state === "running") void this.refresh();
				break;
			case "assistant_message_start":
			case "assistant_message_end":
				return true;
			case "rpc_message": {
				if (chatRpcMessageContextTokens(event.message) !== undefined) {
					// message_end covers persisted prompts and tool results, not just visible text.
					return true;
				}
				if (chatRpcRenamesSession(event.message)) void this.refresh();
				break;
			}
		}
		return false;
	}

	/** Re-reads the stats; Pi may return no usage until after compaction. */
	async refreshStats(): Promise<void> {
		const state = this.current();
		if (!state) return;
		const open = this.opens;
		const request = ++this.statsRequests;
		const stats = await this.rpc<PiSessionStats>(state.sessionKey, {
			type: "get_session_stats",
		});
		if (request !== this.statsRequests || open !== this.opens || !stats) return;
		const compactedTokens = this.compactedContextTokens;
		if (
			finiteNumber(stats.contextUsage?.tokens) !== undefined ||
			finiteNumber(stats.contextUsage?.percent) !== undefined
		) {
			this.compactedContextTokens = undefined;
		}
		this.update({
			session: mergeSessionStats(
				this.current()?.session ?? null,
				stats,
				compactedTokens,
			),
		});
	}

	async setModel(model: PiModel): Promise<void> {
		const selection = { provider: model.provider, id: model.id };
		if (getPiModelThinkingLevels(model).length === 0) {
			// A provisional catalog cannot resolve defaults; let the Host use Pi's capabilities.
			await this.choose({ model: selection });
			return;
		}
		const catalogState = this.catalog();
		const modelDefault = getProjectScopeModelThinkingLevel(
			catalogState?.scope,
			model,
			catalogState?.catalog?.models,
		);
		const thinking = resolveEffectivePiThinkingLevel({
			model,
			modelDefault,
			globalDefault: this.defaultThinkingLevel(),
			fallback: model.defaultThinkingLevel ?? null,
		});
		await this.choose({ model: selection, thinking });
	}

	async setThinkingLevel(thinking: PiThinkingLevel): Promise<void> {
		await this.choose({ thinking });
	}

	async setSendMode(sendMode: PersistedComposerSendMode): Promise<void> {
		this.sendMode.set(sendMode);
		await this.choose({ sendMode });
	}

	async cycleScopeModel(): Promise<void> {
		if (!this.catalogReady) return;
		const next = getNextPiScopeModel(
			this.scopeModels,
			this.current()?.model ?? null,
		);
		if (next) await this.setModel(next);
	}

	private async choose(partial: RunConfigPartial): Promise<void> {
		const state = this.current();
		if (!state) return;
		const open = this.opens;
		this.update({ changing: true, error: null });
		try {
			await this.client.setRunConfig(state.sessionKey, partial);
			if (open !== this.opens) return;
			await this.readConfig(state.sessionKey, open);
		} catch (error) {
			if (open === this.opens) {
				if (partial.sendMode && this.sendMode() === partial.sendMode)
					this.sendMode.set(this.config?.desired.sendMode ?? "steer");
				this.update({ error: String(error) });
			}
		} finally {
			if (open === this.opens) this.update({ changing: false });
		}
	}

	private rpc<T>(
		sessionKey: string,
		command: Record<string, unknown>,
		canDispatch?: () => boolean,
	): Promise<T | undefined> {
		return requestPiRpcReply<T>(
			this.client,
			sessionKey,
			command,
			RPC_TIMEOUT_MS,
			canDispatch,
		).then(
			(reply) => reply?.data,
			() => undefined,
		);
	}

	private update(patch: Partial<ChatRunConfigState>): void {
		const state = this.current();
		if (state) this.current.set({ ...state, ...patch });
	}
}

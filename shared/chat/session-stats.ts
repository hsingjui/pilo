import type { PiSessionStats } from "@shared/api/pi-runtime-types";
import { finiteNumber } from "../format-numbers";

/** 会话头与 composer 展示用的会话运行态覆盖层。 */
export type ChatSessionRuntimeState = {
	sessionId?: string;
	sessionPath?: string;
	name?: string;
	tokens?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
	};
	cost?: number;
	contextTokens?: number | null;
	contextWindow?: number;
	contextPercent?: number | null;
	/** Pi 暂无占用也没有压缩估算时，保留上一次已知值并标为待更新。 */
	contextStale?: boolean;
};

/** A model pick changes the window before Pi reports any new session stats. */
export function getComposerContextUsage(
	usage: ChatSessionRuntimeState | null | undefined,
	modelContextWindow: number | undefined,
) {
	const contextTokens = finiteNumber(usage?.contextTokens);
	const reportedWindow = finiteNumber(usage?.contextWindow);
	const selectedWindow = finiteNumber(modelContextWindow);
	const contextWindow =
		selectedWindow !== undefined && selectedWindow > 0
			? selectedWindow
			: reportedWindow;
	let contextPercent: number | undefined;
	if (contextWindow !== undefined && contextWindow > 0) {
		if (contextTokens !== undefined) {
			contextPercent = (contextTokens / contextWindow) * 100;
		} else if (!usage) {
			contextPercent = 0;
		}
	}
	if (contextWindow === reportedWindow) {
		contextPercent ??= finiteNumber(usage?.contextPercent);
	}
	return {
		contextTokens,
		contextWindow,
		contextPercent,
	};
}

function isKnownContextValue(value: number | null | undefined) {
	return typeof value === "number" && Number.isFinite(value);
}

export function mergeRefreshedSessionState(
	previous: ChatSessionRuntimeState | null,
	state: ChatSessionRuntimeState,
) {
	// Pi 在压缩后到下一次模型响应前会返回未知的 contextUsage。保留上一次
	// 已知占用并标记为待更新，避免占用指示器退化成未知/加载状态。
	const contextUnknown =
		!isKnownContextValue(state.contextPercent) &&
		!isKnownContextValue(state.contextTokens);
	if (
		!contextUnknown ||
		!previous ||
		(!isKnownContextValue(previous.contextPercent) &&
			!isKnownContextValue(previous.contextTokens))
	) {
		return { ...state, contextStale: false };
	}
	return {
		...state,
		contextTokens: previous.contextTokens,
		contextPercent: previous.contextPercent,
		contextWindow: state.contextWindow ?? previous.contextWindow,
		contextStale: true,
	};
}

export function mergeSessionStats(
	previous: ChatSessionRuntimeState | null,
	stats: PiSessionStats,
	compactedTokens: number | undefined,
) {
	const context = stats.contextUsage;
	const tokens = finiteNumber(context?.tokens);
	const percent = finiteNumber(context?.percent);
	const fallback =
		tokens === undefined && percent === undefined ? compactedTokens : undefined;
	return mergeRefreshedSessionState(previous, {
		...previous,
		tokens: stats.tokens,
		cost: stats.cost,
		contextTokens: fallback ?? context?.tokens,
		contextWindow: context?.contextWindow ?? previous?.contextWindow,
		contextPercent: context?.percent,
	});
}

import { CircleAlert, Sparkles } from "lucide-react";
import {
	type MouseEvent,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import {
	lastThinkingLine,
	pickCompactLiveActivity,
	pickCompactLivePreview,
	shouldAutoCollapseAssistantActivity,
	summarizeAssistantActivity,
	trimBlankEdgeLines,
	type AssistantContentDisplaySections,
	type AssistantContentItem,
} from "@shared/chat/chat-activity-state";
import type {
	AssistantActivity,
	ToolCallActivity,
} from "@shared/chat/chat-activity-types";
import {
	fileBasename,
	toolFilePath,
	toolPreview,
} from "@shared/chat/chat-tool-result";
import {
	countChatTodos,
	isChatTodoTool,
	parseChatTodos,
} from "@shared/chat/chat-todos";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Collapsible } from "../ui/collapsible";
import {
	activitySummaryLabel,
	runningToolLabel,
	toolLabel,
	toolSkillName,
	workDurationText,
} from "./chat-activity-labels";
import { useChatDisclosure } from "./chat-expansion";

const TICKER_PREVIEW_CHARS = 8_000;

export interface CompactWorkPreferences {
	collapseCompletedActivity: boolean;
	compactOutput: boolean;
	showWorkDuration: boolean;
}

/**
 * Splits a finished reply's content for compact output: keeps the final
 * contiguous text run expanded and folds earlier work plus any trailing
 * activity left behind by a stopped/failed turn.
 */
export function splitCompactCompletedContent(
	items: readonly AssistantContentItem[],
): AssistantContentDisplaySections {
	const visible = items.filter(
		(item) => item.type !== "text" || item.text.trim().length > 0,
	);
	const last = visible.findLastIndex((item) => item.type === "text");
	if (last < 0) {
		return {
			work: visible,
			final: [],
			hasCollapsedWork: visible.length > 0,
		};
	}
	let first = last;
	while (visible[first - 1]?.type === "text") first -= 1;
	const work = [...visible.slice(0, first), ...visible.slice(last + 1)];
	return {
		work,
		final: visible.slice(first, last + 1),
		hasCollapsedWork: work.length > 0,
	};
}

export function ActivityPulseDot() {
	return (
		<span
			aria-hidden="true"
			className="flex size-3.5 shrink-0 items-center justify-center"
		>
			<span className="chat-agent-activity-dot-pulse size-1.5 rounded-full bg-primary" />
		</span>
	);
}

export function AgentActivityIndicator({
	label,
	className = "",
}: {
	label: string;
	className?: string;
}) {
	return (
		<div
			className={`flex min-h-6 items-center gap-1.5 text-[length:var(--pilo-reading-font-size)] leading-snug text-primary ${className}`}
		>
			<ActivityPulseDot />
			<span className="chat-agent-activity-label font-medium" data-text={label}>
				{label}
			</span>
		</div>
	);
}

function compactToolDisplay(activity: ToolCallActivity) {
	const filePath = toolFilePath(activity);
	const skillName = toolSkillName(activity, filePath);
	const todos =
		!activity.isError && isChatTodoTool(activity.toolName)
			? parseChatTodos(activity.args, activity.result)
			: null;
	const label =
		activity.status === "running"
			? runningToolLabel(activity.toolName, skillName !== null)
			: skillName
				? t("chat.skill")
				: toolLabel(activity.toolName);
	const rawPreview = toolPreview(activity);
	const preview = todos
		? t("chat.todoProgress", {
				done: countChatTodos(todos).completed,
				total: todos.length,
			})
		: (skillName ?? (filePath ? fileBasename(filePath) : rawPreview));
	return {
		isSkill: skillName !== null,
		label,
		preview,
		tooltip: filePath ?? rawPreview,
	};
}

/** The turn clock while streaming, or the work summary once finished. */
export function CompactWorkHeader({
	streaming,
	workClockStartedAtMs,
	workDurationMs,
	activities,
	showWorkDuration,
}: {
	streaming: boolean;
	workClockStartedAtMs?: number;
	workDurationMs?: number;
	activities: readonly AssistantActivity[];
	showWorkDuration: boolean;
}) {
	const [now, setNow] = useState(() => performance.now());

	useEffect(() => {
		if (!streaming || !showWorkDuration || workClockStartedAtMs === undefined) {
			return;
		}
		setNow(performance.now());
		const timer = window.setInterval(() => setNow(performance.now()), 1_000);
		return () => window.clearInterval(timer);
	}, [streaming, showWorkDuration, workClockStartedAtMs]);

	const title = useMemo(() => {
		if (!showWorkDuration) return t("chat.workActivity");
		if (streaming) {
			if (workClockStartedAtMs === undefined) return t("chat.workActivity");
			const elapsedMs = Math.max(0, now - workClockStartedAtMs);
			return t("chat.workingDuration", {
				duration: workDurationText(elapsedMs),
			});
		}
		return workDurationMs === undefined
			? t("chat.workActivity")
			: t("chat.workDuration", { duration: workDurationText(workDurationMs) });
	}, [streaming, showWorkDuration, workClockStartedAtMs, workDurationMs, now]);

	const failed = useMemo(() => {
		if (!streaming) {
			return activities.some(
				(item) => item.type === "tool" && item.isError === true,
			);
		}
		const current = pickCompactLiveActivity(activities);
		return current?.type === "tool" && current.isError === true;
	}, [streaming, activities]);

	return (
		<div className="flex min-h-7 w-full items-center justify-between gap-1.5 py-0.5">
			<div className="flex min-w-0 flex-1 items-center gap-1.5">
				{streaming && activities.length > 0 ? <ActivityPulseDot /> : null}
				<span className="min-w-0 shrink truncate font-sans text-[length:var(--pilo-reading-font-size)] leading-snug font-medium tabular-nums text-muted-foreground">
					{title}
				</span>
			</div>
			{failed ? (
				<CircleAlert className="size-3.5 shrink-0 text-destructive" />
			) : null}
		</div>
	);
}

/** One independently collapsible run of activity between assistant text blocks in compact mode. */
export function CompactActivityGroup({
	messageId,
	groupKey,
	activities,
	live,
	followedByText,
	preferences,
	renderToolIcon,
	renderItems,
}: {
	messageId: string;
	groupKey: string;
	activities: readonly AssistantActivity[];
	live: boolean;
	followedByText: boolean;
	preferences: CompactWorkPreferences;
	renderToolIcon: (toolName: string, isSkill: boolean) => ReactNode;
	renderItems: () => ReactNode;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const settled = !live || followedByText;
	const collapse = preferences.collapseCompletedActivity;
	const expansionKey = `${groupKey}:group`;
	const defaultOpen = !live && !collapse;
	useSignal(expansion.version);
	const open = expansion.isOpen(expansionKey, defaultOpen);
	const prevEligibleRef = useRef(settled && collapse);

	useEffect(() => {
		const eligible = settled && collapse;
		const prev = prevEligibleRef.current;
		prevEligibleRef.current = eligible;
		if (
			shouldAutoCollapseAssistantActivity(prev, eligible) &&
			!expansion.hasUserExpandedActivity(messageId, groupKey, activities)
		) {
			expansion.setOpen(expansionKey, false);
		}
	}, [
		settled,
		collapse,
		expansion,
		expansionKey,
		messageId,
		groupKey,
		activities,
	]);

	const toggleOpen = (event: MouseEvent<HTMLButtonElement>) => {
		const next = !open;
		expansion.setOpen(expansionKey, next);
		onDisclosure(next, {
			anchorEl: event.currentTarget,
			collapsibleEl: collapsibleRef.current,
		});
	};

	const preview = useMemo(
		() => pickCompactLivePreview(activities),
		[activities],
	);
	const liveActivity = preview.liveActivity;
	const latestThought =
		preview.latestThought ??
		(liveActivity?.type === "thinking" ? liveActivity : null);
	const thoughtLine = useMemo(
		() => lastThinkingLine(latestThought?.text ?? "", TICKER_PREVIEW_CHARS),
		[latestThought?.text],
	);
	const thoughtTooltip = useMemo(() => {
		const text = latestThought?.text;
		return text ? trimBlankEdgeLines(text) || undefined : undefined;
	}, [latestThought?.text]);
	const hasThought = thoughtLine.length > 0;

	const liveToolDisplay = useMemo(
		() =>
			liveActivity?.type === "tool" ? compactToolDisplay(liveActivity) : null,
		[liveActivity],
	);

	const summaryLabel = useMemo(
		() => activitySummaryLabel(summarizeAssistantActivity(activities)),
		[activities],
	);

	const activeStepKey = liveActivity
		? `${liveActivity.type}:${liveActivity.id}`
		: "";
	const lastStepKeyRef = useRef<string | null>(null);
	const shouldAnimateTicker =
		activeStepKey !== "" &&
		lastStepKeyRef.current !== null &&
		lastStepKeyRef.current !== activeStepKey;
	useEffect(() => {
		if (activeStepKey) lastStepKeyRef.current = activeStepKey;
	}, [activeStepKey]);

	const rowClass =
		"-mx-1 flex min-h-6 w-[calc(100%+0.5rem)] cursor-pointer items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0.5 text-left text-[length:var(--pilo-reading-font-size)] leading-snug transition-colors duration-[var(--dur-1)] hover:bg-hover hover:text-foreground";

	return (
		<div className="w-full min-w-0">
			{settled ? (
				<button
					type="button"
					aria-expanded={open}
					onClick={toggleOpen}
					className={`${rowClass} text-muted-foreground ${open ? "bg-hover" : ""}`}
				>
					{hasThought || liveActivity?.type === "thinking" ? (
						<Sparkles className="size-3.5 shrink-0" />
					) : liveActivity?.type === "tool" && liveToolDisplay ? (
						renderToolIcon(liveActivity.toolName, liveToolDisplay.isSkill)
					) : null}
					<span className="min-w-0 flex-1 truncate">{summaryLabel}</span>
				</button>
			) : (
				<div className="flex flex-col gap-0.5">
					{hasThought ? (
						<button
							type="button"
							aria-expanded={open}
							title={thoughtTooltip}
							onClick={toggleOpen}
							className={`${rowClass} text-muted-foreground ${open ? "bg-hover" : ""}`}
						>
							<Sparkles className="size-3.5 shrink-0" />
							<span className="min-w-0 flex-1 truncate">{thoughtLine}</span>
						</button>
					) : null}
					{liveActivity ? (
						<button
							type="button"
							aria-expanded={open}
							title={liveToolDisplay?.tooltip ?? undefined}
							onClick={toggleOpen}
							className={`${rowClass} ${
								liveActivity.type === "tool" && liveActivity.isError
									? "text-destructive"
									: "text-muted-foreground"
							} ${open && !hasThought ? "bg-hover" : ""}`}
						>
							<span
								key={activeStepKey}
								className={`flex min-w-0 flex-1 items-center gap-1.5 ${
									shouldAnimateTicker ? "chat-compact-ticker-enter" : ""
								}`}
							>
								{liveActivity.type === "thinking" ? (
									<>
										<Sparkles className="size-3.5 shrink-0" />
										<span className="shrink-0 font-medium">
											{liveActivity.status === "running"
												? t("chat.thinking")
												: t("chat.thought")}
										</span>
									</>
								) : liveToolDisplay ? (
									<>
										{renderToolIcon(
											liveActivity.toolName,
											liveToolDisplay.isSkill,
										)}
										<span className="min-w-0 flex-1 truncate font-medium">
											<span>{liveToolDisplay.label}</span>
											{liveToolDisplay.preview ? (
												<span className="font-mono text-[length:var(--pilo-code-font-size)] font-normal text-muted-foreground">
													{"\u2002"}
													{liveToolDisplay.preview}
												</span>
											) : null}
										</span>
									</>
								) : null}
							</span>
						</button>
					) : null}
				</div>
			)}

			<Collapsible
				open={open}
				panelRef={collapsibleRef}
				className="-mx-1"
				onClosed={() => {
					expansion.collapseActivityDetails(messageId, activities, groupKey);
					onDisclosureSettled();
				}}
			>
				<div className="scrollbar-pro mt-0.5 max-h-80 overflow-y-auto px-1 pr-2 pb-0.5">
					{renderItems()}
				</div>
			</Collapsible>
		</div>
	);
}

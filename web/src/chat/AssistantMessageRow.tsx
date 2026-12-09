import { hasTokenUsage } from "@shared/api/token-usage";
import {
	getAssistantActivities,
	getAssistantMessageContent,
	getAssistantStreamingState,
	splitAssistantContentForDisplay,
} from "@shared/chat/chat-activity-state";
import type { ChatMessageEntrance } from "@shared/chat/chat-message-entrance";
import type { ChatMessage } from "@shared/chat/conversation-types";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { AlertCircle, GitFork, Loader2 } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import {
	ChatCopyButton,
	ReplyTimeLabel,
	TurnUsagePopover,
} from "./ChatTurnMeta";
import {
	CompactCompletedRegion,
	WorkSegmentsView,
	WorkedRegion,
} from "./ChatWorkRegions";
import {
	AgentActivityIndicator,
	CompactWorkHeader,
	splitCompactCompletedContent,
} from "./CompactActivity";
import { workDurationText } from "../../../app/lib/chat-activity-labels";
import type { ChatWorkPreferences } from "./chat-types";

const STALLED_PREFIX = "PILO_STREAM_STALLED:";

export const AssistantMessageRow = memo(function AssistantMessageRow({
	message,
	entrance = null,
	onEntranceConsumed,
	isDesktop,
	preferences,
	canFork = true,
	onFork,
	forking,
	forkDisabled,
	onPreviewImage,
	onOpenFile,
}: {
	message: Extract<ChatMessage, { role: "assistant" }>;
	entrance?: ChatMessageEntrance | null;
	onEntranceConsumed?: (messageId: string) => void;
	isDesktop: boolean;
	preferences: ChatWorkPreferences;
	canFork?: boolean;
	onFork?: (messageId: string) => void;
	forking?: boolean;
	forkDisabled?: boolean;
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const [initialEntrance] = useState(() => entrance);
	useEffect(() => {
		if (!initialEntrance || !onEntranceConsumed) return;
		const frame = requestAnimationFrame(() => onEntranceConsumed(message.id));
		return () => cancelAnimationFrame(frame);
	}, [initialEntrance, message.id, onEntranceConsumed]);

	const items = useMemo(() => getAssistantMessageContent(message), [message]);
	const activities = useMemo(() => getAssistantActivities(items), [items]);

	const keepWorkExpanded =
		message.streaming === true ||
		message.completion === "continued" ||
		message.completion === "interrupted" ||
		message.stopReason === "aborted";

	const sections = useMemo(() => {
		if (preferences.compactOutput && message.streaming !== true) {
			return splitCompactCompletedContent(items);
		}
		return splitAssistantContentForDisplay(
			items,
			!keepWorkExpanded,
			Boolean(message.errorMessage),
		);
	}, [
		items,
		preferences.compactOutput,
		message.streaming,
		keepWorkExpanded,
		message.errorMessage,
	]);

	const hasVisibleFinalText = useMemo(
		() =>
			sections.final.some(
				(item) => item.type === "text" && item.text.trim().length > 0,
			),
		[sections.final],
	);

	const hasVisibleAnyContent = useMemo(
		() =>
			activities.length > 0 ||
			items.some((item) => item.type === "text" && item.text.trim().length > 0),
		[activities, items],
	);

	const copyText = useMemo(
		() =>
			sections.final
				.flatMap((item) => (item.type === "text" ? [item.text] : []))
				.join(""),
		[sections.final],
	);
	const hasCopyText = Boolean(copyText.trim());

	const turnUsage = hasTokenUsage(message.usage) ? message.usage : null;
	const showFork =
		Boolean(onFork) &&
		canFork &&
		message.streaming !== true &&
		message.completion !== "continued" &&
		!message.errorMessage &&
		message.stopReason !== "aborted";

	const streamingState =
		preferences.compactOutput && hasVisibleAnyContent
			? null
			: getAssistantStreamingState({
					text: message.text,
					activity: activities,
					streaming: message.streaming,
					emptyState: message.pendingStatus ?? "waitingResponse",
				});
	const streamingLabel = streamingState ? t(`chat.${streamingState}`) : "";
	const stopped = message.stopReason === "aborted";

	const errorText = message.errorMessage?.startsWith(STALLED_PREFIX)
		? t("chat.modelStreamStalled")
		: message.errorMessage;

	const duration =
		preferences.showWorkDuration &&
		activities.length === 0 &&
		message.workDurationMs !== undefined
			? workDurationText(message.workDurationMs)
			: "";

	const showFooter =
		!streamingLabel &&
		!stopped &&
		message.streaming !== true &&
		!(message.completion === "continued" && !hasCopyText && !turnUsage) &&
		Boolean(hasCopyText || message.time || duration || turnUsage || showFork);

	const workActive = keepWorkExpanded && activities.length > 0;
	const workLayout = preferences.compactOutput
		? message.streaming === true
			? "compact"
			: sections.hasCollapsedWork
				? "compactComplete"
				: workActive
					? "active"
					: "plain"
		: workActive
			? "active"
			: sections.hasCollapsedWork
				? "folded"
				: "plain";
	const prevStreamRef = useRef<{ id: string; streaming: boolean }>({
		id: message.id,
		streaming: message.streaming === true,
	});
	const justFinishedStreaming =
		prevStreamRef.current.id === message.id &&
		prevStreamRef.current.streaming &&
		message.streaming !== true;
	useEffect(() => {
		prevStreamRef.current = {
			id: message.id,
			streaming: message.streaming === true,
		};
	}, [message.id, message.streaming]);

	const showCompactLiveHeader =
		preferences.showWorkDuration || activities.length > 0;
	const hasCompactLiveBody = activities.length > 0 || hasVisibleFinalText;

	const entranceClass = initialEntrance
		? initialEntrance.staggered
			? " chat-assistant-message-enter-staggered"
			: " chat-assistant-message-enter"
		: "";

	return (
		<article
			className={`group flex flex-col ${
				isDesktop && showFooter ? "pt-3 pb-0" : "py-3"
			}${entranceClass}`}
		>
			<div className="min-w-0">
				{workLayout === "compact" ? (
					<div
						className={
							showCompactLiveHeader || hasCompactLiveBody
								? hasCompactLiveBody
									? "mt-0.5 mb-1 w-full"
									: "mt-0.5 mb-0.5 w-full"
								: "w-full"
						}
					>
						{showCompactLiveHeader ? (
							<div>
								<CompactWorkHeader
									streaming
									workClockStartedAtMs={message.workClockStartedAtMs}
									workDurationMs={message.workDurationMs}
									activities={activities}
									showWorkDuration={preferences.showWorkDuration}
								/>
								<div aria-hidden="true" className="mt-0.5 h-px bg-border/60" />
							</div>
						) : null}
						{hasCompactLiveBody ? (
							<div className={showCompactLiveHeader ? "pt-1.5" : undefined}>
								<WorkSegmentsView
									messageId={message.id}
									content={sections.final}
									streaming
									preferences={preferences}
									compact="grouped"
									onPreviewImage={onPreviewImage}
									onOpenFile={onOpenFile}
								/>
							</div>
						) : null}
					</div>
				) : workLayout === "compactComplete" ? (
					<>
						<CompactCompletedRegion
							messageId={message.id}
							work={sections.work}
							activities={activities}
							workDurationMs={message.workDurationMs}
							preferences={preferences}
							autoCollapseFromStream={justFinishedStreaming}
							onPreviewImage={onPreviewImage}
							onOpenFile={onOpenFile}
						/>
						<WorkSegmentsView
							messageId={message.id}
							content={sections.final}
							streaming={false}
							preferences={preferences}
							onPreviewImage={onPreviewImage}
							onOpenFile={onOpenFile}
						/>
					</>
				) : workLayout === "active" || workLayout === "folded" ? (
					<>
						<WorkedRegion
							messageId={message.id}
							content={workLayout === "active" ? sections.final : sections.work}
							active={workLayout === "active"}
							streaming={workLayout === "active" && Boolean(message.streaming)}
							workDurationMs={message.workDurationMs}
							followedByTextAfterContent={
								workLayout === "folded" && hasVisibleFinalText
							}
							preferences={preferences}
							onPreviewImage={onPreviewImage}
							onOpenFile={onOpenFile}
						/>
						{workLayout === "folded" ? (
							<WorkSegmentsView
								messageId={message.id}
								content={sections.final}
								streaming={Boolean(message.streaming)}
								preferences={preferences}
								onPreviewImage={onPreviewImage}
								onOpenFile={onOpenFile}
							/>
						) : null}
					</>
				) : (
					<WorkSegmentsView
						messageId={message.id}
						content={sections.final}
						streaming={Boolean(message.streaming)}
						durationMs={message.workDurationMs}
						preferences={preferences}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				)}

				{errorText ? (
					<div
						role="alert"
						className="mt-2 flex items-center gap-2 rounded-(--pilo-radius-lg) border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
					>
						<AlertCircle className="size-3.5 shrink-0" />
						<span className="min-w-0 [overflow-wrap:anywhere]">
							{errorText}
						</span>
					</div>
				) : null}

				{streamingLabel ? (
					<AgentActivityIndicator label={streamingLabel} className="mt-1" />
				) : stopped ? (
					<div className="mt-1 flex min-h-6 items-center">
						<span className="text-xs text-muted-foreground">
							{t("chat.stopped")}
						</span>
					</div>
				) : showFooter ? (
					<div
						className={`touch-reveal flex flex-wrap items-center gap-2 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 ${
							isDesktop ? "min-h-6" : "mt-0.5 min-h-11"
						}`}
					>
						{hasCopyText || showFork ? (
							<div className="flex items-center">
								{hasCopyText ? (
									<ChatCopyButton text={copyText} isDesktop={isDesktop} />
								) : null}
								{showFork ? (
									<button
										type="button"
										disabled={forkDisabled || forking}
										onClick={() => onFork?.(message.id)}
										aria-label={t(
											forking ? "chat.forking" : "chat.forkNewSession",
										)}
										title={t(forking ? "chat.forking" : "chat.forkNewSession")}
										className={`inline-flex cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40 ${
											isDesktop ? "size-6" : "h-10 min-w-8 px-1.5"
										}`}
									>
										{forking ? (
											<Loader2 className="size-3.5 animate-spin" />
										) : (
											<GitFork className="size-3.5" />
										)}
									</button>
								) : null}
							</div>
						) : null}
						{message.time ? (
							<ReplyTimeLabel
								time={message.time}
								endedAtMs={message.endedAtMs}
								isDesktop={isDesktop}
							/>
						) : null}
						{message.time && duration ? (
							<span aria-hidden="true" className="text-[12px]">
								·
							</span>
						) : null}
						{duration ? (
							<span className="font-mono text-[12px] leading-[18px] tabular-nums text-muted-foreground">
								{duration}
							</span>
						) : null}
						{turnUsage && (message.time || duration) ? (
							<span aria-hidden="true" className="text-[12px]">
								·
							</span>
						) : null}
						{turnUsage ? (
							<TurnUsagePopover usage={turnUsage} isDesktop={isDesktop} />
						) : null}
					</div>
				) : null}
			</div>
		</article>
	);
});

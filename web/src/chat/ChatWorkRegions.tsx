import type { AssistantContentItem } from "@shared/chat/chat-activity-state";
import type { AssistantActivity } from "@shared/chat/chat-activity-types";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Collapsible } from "../ui";
import { ActivityGroupBlock, ActivityItemsList } from "./ActivityGroupBlock";
import { ToolIcon } from "./ChatToolActivity";
import { CompactActivityGroup, CompactWorkHeader } from "./CompactActivity";
import { MarkdownText } from "./MarkdownText";
import { workDurationText } from "./chat-activity-labels";
import { useChatDisclosure, type WebChatExpansion } from "./chat-expansion";
import type { ChatWorkPreferences } from "./chat-types";

type WorkSegment =
	| { kind: "text"; id: string; text: string; isLast: boolean }
	| {
			kind: "activity";
			id: string;
			items: AssistantActivity[];
			followedByText: boolean;
			first: boolean;
	  };

function buildWorkSegments(
	items: readonly AssistantContentItem[],
	followedByTextAfterContent: boolean,
): WorkSegment[] {
	const visible = items.filter(
		(item) => item.type !== "text" || item.text.trim().length > 0,
	);
	const segments: WorkSegment[] = [];
	let first = true;
	for (let i = 0; i < visible.length; i += 1) {
		const item = visible[i];
		if (item.type === "text") {
			segments.push({
				kind: "text",
				id: item.id,
				text: item.text,
				isLast: i === visible.length - 1,
			});
			continue;
		}
		const group: AssistantActivity[] = [];
		const start = i;
		while (i < visible.length && visible[i].type !== "text") {
			group.push(visible[i] as AssistantActivity);
			i += 1;
		}
		i -= 1;
		const next = visible[i + 1];
		segments.push({
			kind: "activity",
			id: group[0]?.id ?? `activity-${start}`,
			items: group,
			followedByText:
				next?.type === "text" ||
				(i === visible.length - 1 && followedByTextAfterContent),
			first,
		});
		first = false;
	}
	return segments;
}

export function WorkSegmentsView({
	messageId,
	content,
	streaming,
	durationMs,
	followedByTextAfterContent = false,
	preferences,
	compact,
	onPreviewImage,
	onOpenFile,
}: {
	messageId: string;
	content: readonly AssistantContentItem[];
	streaming: boolean;
	durationMs?: number;
	followedByTextAfterContent?: boolean;
	preferences: ChatWorkPreferences;
	compact?: "grouped" | "expanded";
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const segments = useMemo(
		() => buildWorkSegments(content, followedByTextAfterContent),
		[content, followedByTextAfterContent],
	);
	return (
		<div
			className={
				compact ? "flex w-full min-w-0 flex-col gap-1.5" : "w-full min-w-0"
			}
		>
			{segments.map((segment) => {
				const segmentScopeKey = `${messageId}:${segment.id}`;
				return segment.kind === "text" ? (
					<MarkdownText
						key={segment.id}
						text={segment.text}
						streaming={streaming && segment.isLast}
					/>
				) : compact === "expanded" ? (
					<ActivityItemsList
						key={segment.id}
						messageId={messageId}
						scopeKey={segmentScopeKey}
						activities={segment.items}
						showDuration={preferences.showWorkDuration}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				) : compact === "grouped" ? (
					<CompactActivityGroup
						key={segment.id}
						messageId={messageId}
						groupKey={segmentScopeKey}
						activities={segment.items}
						live={streaming}
						followedByText={segment.followedByText}
						preferences={preferences}
						renderToolIcon={(toolName, isSkill) => (
							<ToolIcon toolName={toolName} isSkill={isSkill} />
						)}
						renderItems={() => (
							<ActivityItemsList
								messageId={messageId}
								scopeKey={segmentScopeKey}
								activities={segment.items}
								showDuration={preferences.showWorkDuration}
								onPreviewImage={onPreviewImage}
								onOpenFile={onOpenFile}
							/>
						)}
					/>
				) : (
					<ActivityGroupBlock
						key={segment.id}
						messageId={messageId}
						groupKey={segmentScopeKey}
						activities={segment.items}
						followedByText={segment.followedByText}
						durationMs={segment.first ? durationMs : undefined}
						preferences={preferences}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				);
			})}
		</div>
	);
}

function hasExpandedWorkDetails(
	expansion: WebChatExpansion,
	messageId: string,
	content: readonly AssistantContentItem[],
): boolean {
	if (expansion.hasUserExpandedActivity(messageId, messageId, content)) {
		return true;
	}
	return buildWorkSegments(content, false).some(
		(segment) =>
			segment.kind === "activity" &&
			expansion.hasUserExpandedActivity(
				messageId,
				`${messageId}:${segment.id}`,
				segment.items,
			),
	);
}

function collapseWorkDetails(
	expansion: WebChatExpansion,
	messageId: string,
	content: readonly AssistantContentItem[],
): void {
	expansion.collapseActivityDetails(messageId, content, messageId);
	for (const segment of buildWorkSegments(content, false)) {
		if (segment.kind !== "activity") continue;
		const segmentScopeKey = `${messageId}:${segment.id}`;
		expansion.collapseActivityDetails(
			messageId,
			segment.items,
			segmentScopeKey,
		);
		if (expansion.isOpen(`${segmentScopeKey}:group`, false)) {
			expansion.setOpen(`${segmentScopeKey}:group`, false);
		}
	}
}

export function CompactCompletedRegion({
	messageId,
	work,
	activities,
	workDurationMs,
	preferences,
	autoCollapseFromStream = false,
	onPreviewImage,
	onOpenFile,
}: {
	messageId: string;
	work: readonly AssistantContentItem[];
	activities: readonly AssistantActivity[];
	workDurationMs?: number;
	preferences: ChatWorkPreferences;
	autoCollapseFromStream?: boolean;
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const expansionKey = `compact:${messageId}:region`;
	useSignal(expansion.version);
	const hasExpandedDetail = hasExpandedWorkDetails(expansion, messageId, work);
	const open = expansion.isOpen(
		expansionKey,
		!preferences.collapseCompletedActivity || hasExpandedDetail,
	);
	const shouldAnimateFromStream =
		autoCollapseFromStream &&
		preferences.collapseCompletedActivity &&
		!expansion.hasChoice(expansionKey) &&
		!hasExpandedDetail;
	const [streamCollapsing, setStreamCollapsing] = useState(
		shouldAnimateFromStream,
	);
	const [streamVisualOpen, setStreamVisualOpen] = useState(
		shouldAnimateFromStream,
	);

	useEffect(() => {
		if (!streamCollapsing) return;
		const reduced =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (reduced) {
			setStreamVisualOpen(false);
			setStreamCollapsing(false);
			return;
		}
		let frame2: number | null = null;
		const frame1 = window.requestAnimationFrame(() => {
			frame2 = window.requestAnimationFrame(() => {
				setStreamVisualOpen(false);
			});
		});
		return () => {
			window.cancelAnimationFrame(frame1);
			if (frame2 !== null) window.cancelAnimationFrame(frame2);
		};
	}, [streamCollapsing]);

	const effectiveOpen = streamCollapsing ? streamVisualOpen : open;

	return (
		<div className="mt-0.5 mb-1 w-full">
			<button
				type="button"
				aria-expanded={effectiveOpen}
				onClick={(event) => {
					const next = streamCollapsing ? true : !open;
					if (streamCollapsing) {
						setStreamCollapsing(false);
						setStreamVisualOpen(false);
					}
					expansion.setOpen(expansionKey, next);
					onDisclosure(next, {
						anchorEl: event.currentTarget,
						collapsibleEl: collapsibleRef.current,
					});
				}}
				className="-mx-1 flex min-h-7 w-[calc(100%+0.5rem)] cursor-pointer items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0 text-left text-muted-foreground transition-colors duration-[var(--dur-1)] hover:bg-hover"
			>
				<ChevronRight
					className={`pilo-chevron-motion size-3.5 shrink-0 ${
						effectiveOpen ? "rotate-90" : ""
					}`}
				/>
				<div className="min-w-0 flex-1">
					<CompactWorkHeader
						streaming={false}
						workDurationMs={workDurationMs}
						activities={activities}
						showWorkDuration={preferences.showWorkDuration}
					/>
				</div>
			</button>
			<Collapsible
				open={effectiveOpen}
				panelRef={collapsibleRef}
				className="-mx-1"
				onClosed={() => {
					if (streamCollapsing) {
						setStreamCollapsing(false);
					}
					collapseWorkDetails(expansion, messageId, work);
					onDisclosureSettled();
				}}
			>
				<div className="scrollbar-pro mt-0.5 max-h-80 overflow-y-auto px-1 pr-2 pb-0.5">
					<WorkSegmentsView
						messageId={messageId}
						content={work}
						streaming={false}
						preferences={preferences}
						compact={streamCollapsing ? "grouped" : "expanded"}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				</div>
			</Collapsible>
		</div>
	);
}

export function WorkedRegion({
	messageId,
	content,
	active,
	streaming,
	workDurationMs,
	followedByTextAfterContent = false,
	preferences,
	onPreviewImage,
	onOpenFile,
}: {
	messageId: string;
	content: readonly AssistantContentItem[];
	active: boolean;
	streaming: boolean;
	workDurationMs?: number;
	followedByTextAfterContent?: boolean;
	preferences: ChatWorkPreferences;
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const expansionKey = `worked:${messageId}:region`;
	useSignal(expansion.version);
	const hasExpandedDetail = hasExpandedWorkDetails(
		expansion,
		messageId,
		content,
	);
	const open = expansion.isOpen(
		expansionKey,
		active || !preferences.collapseCompletedActivity || hasExpandedDetail,
	);

	const label =
		preferences.showWorkDuration && workDurationMs !== undefined
			? t("chat.workDuration", { duration: workDurationText(workDurationMs) })
			: t("chat.workActivity");

	return (
		<div className="mt-0.5 mb-1 w-full">
			<button
				type="button"
				aria-expanded={open}
				onClick={(event) => {
					const next = !open;
					expansion.setOpen(expansionKey, next);
					onDisclosure(next, {
						anchorEl: event.currentTarget,
						collapsibleEl: collapsibleRef.current,
					});
				}}
				className="-mx-1 flex min-h-6 w-[calc(100%+0.5rem)] cursor-pointer items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0.5 text-left text-[length:var(--pilo-reading-font-size)] leading-snug text-muted-foreground transition-colors duration-[var(--dur-1)] hover:bg-hover"
			>
				<ChevronRight
					className={`pilo-chevron-motion size-3.5 shrink-0 ${
						open ? "rotate-90" : ""
					}`}
				/>
				<span className="min-w-0 flex-1 truncate font-medium text-muted-foreground">
					{label}
				</span>
			</button>
			<Collapsible
				open={open}
				panelRef={collapsibleRef}
				className="-mx-1"
				onClosed={() => {
					collapseWorkDetails(expansion, messageId, content);
					onDisclosureSettled();
				}}
			>
				<div className="px-1 pt-0.5">
					<WorkSegmentsView
						messageId={messageId}
						content={content}
						streaming={streaming}
						followedByTextAfterContent={followedByTextAfterContent}
						preferences={preferences}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				</div>
			</Collapsible>
		</div>
	);
}

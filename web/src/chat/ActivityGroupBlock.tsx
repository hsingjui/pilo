import {
	shouldAutoCollapseAssistantActivity,
	shouldInitiallyOpenAssistantActivity,
	summarizeAssistantActivity,
} from "@shared/chat/chat-activity-state";
import type { AssistantActivity } from "@shared/chat/chat-activity-types";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { ChevronRight, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Collapsible } from "../ui";
import { ToolCallRow } from "./ChatToolActivity";
import { ThinkingRow } from "./ThinkingRow";
import {
	activitySummaryLabel,
	runningActivityLabel,
	workDurationText,
} from "../../../app/lib/chat-activity-labels";
import { useChatDisclosure } from "./chat-expansion";
import type { ChatWorkPreferences } from "./chat-types";

export function ActivityItemsList({
	messageId,
	scopeKey,
	activities,
	showDuration,
	onPreviewImage,
	onOpenFile,
}: {
	messageId: string;
	scopeKey: string;
	activities: readonly AssistantActivity[];
	showDuration: boolean;
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	return (
		<div className="flex flex-col gap-0.5">
			{activities.map((activity) =>
				activity.type === "thinking" ? (
					<ThinkingRow
						key={activity.id}
						scopeKey={scopeKey}
						item={activity}
						showDuration={showDuration}
					/>
				) : (
					<ToolCallRow
						key={activity.id}
						messageId={messageId}
						item={activity}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				),
			)}
		</div>
	);
}

export function ActivityGroupBlock({
	messageId,
	groupKey,
	activities,
	followedByText,
	durationMs,
	preferences,
	onPreviewImage,
	onOpenFile,
}: {
	messageId: string;
	groupKey: string;
	activities: readonly AssistantActivity[];
	followedByText: boolean;
	durationMs?: number;
	preferences: ChatWorkPreferences;
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const running = activities.some((a) => a.status === "running");
	const expansionKey = `${groupKey}:group`;
	const initialOpen = shouldInitiallyOpenAssistantActivity({
		followedByText,
		collapseCompletedActivity: preferences.collapseCompletedActivity,
	});
	useSignal(expansion.version);
	const open = expansion.isOpen(expansionKey, initialOpen);
	const prevEligibleRef = useRef(
		followedByText && preferences.collapseCompletedActivity,
	);

	useEffect(() => {
		const eligible = followedByText && preferences.collapseCompletedActivity;
		const prev = prevEligibleRef.current;
		prevEligibleRef.current = eligible;
		if (
			shouldAutoCollapseAssistantActivity(prev, eligible) &&
			!expansion.hasUserExpandedActivity(messageId, groupKey, activities)
		) {
			expansion.setOpen(expansionKey, false);
		}
	}, [
		followedByText,
		preferences.collapseCompletedActivity,
		expansion,
		expansionKey,
		messageId,
		groupKey,
		activities,
	]);

	const duration =
		!running && preferences.showWorkDuration && durationMs !== undefined
			? workDurationText(durationMs)
			: "";
	const label = useMemo(
		() =>
			running
				? runningActivityLabel(activities)
				: activitySummaryLabel(summarizeAssistantActivity(activities)),
		[running, activities],
	);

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
				className="-mx-1 flex min-h-7 w-[calc(100%+0.5rem)] cursor-pointer items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0.5 text-left text-[length:var(--pilo-reading-font-size)] leading-snug text-muted-foreground transition-colors hover:bg-hover"
			>
				<ChevronRight
					className={`pilo-chevron-motion size-3.5 shrink-0 ${
						open ? "rotate-90" : ""
					}`}
				/>
				<span className="flex min-w-0 flex-1 items-center">
					{duration ? (
						<span className="inline-flex shrink-0 items-center">
							<span className="font-medium text-foreground/75">
								{t("chat.workDuration", { duration })}
							</span>
							<span className="mx-1 text-muted-foreground/60">·</span>
						</span>
					) : null}
					<span className="min-w-0 flex-1 truncate font-medium text-muted-foreground">
						{label}
					</span>
				</span>
				{running ? (
					<Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
				) : null}
			</button>
			<Collapsible
				open={open}
				panelRef={collapsibleRef}
				className="-mx-1"
				onClosed={() => {
					expansion.collapseActivityDetails(messageId, activities, groupKey);
					onDisclosureSettled();
				}}
			>
				<div className="px-1 pt-0.5">
					<ActivityItemsList
						messageId={messageId}
						scopeKey={groupKey}
						activities={activities}
						showDuration={preferences.showWorkDuration}
						onPreviewImage={onPreviewImage}
						onOpenFile={onOpenFile}
					/>
				</div>
			</Collapsible>
		</div>
	);
}

import {
	computed,
	effect,
	linkedSignal,
	reduceMotion,
	Text,
	untracked,
	View,
	type ViewRef,
} from "nsh";

import {
	shouldAutoCollapseAssistantActivity,
	shouldInitiallyOpenAssistantActivity,
	summarizeAssistantActivity,
} from "@shared/chat/chat-activity-state";
import type {
	AssistantActivity,
	ThinkingActivity,
	ToolCallActivity,
} from "@shared/chat/chat-activity-types";

import { t } from "../state/i18n";
import { Icon } from "../ui/icon";
import {
	chevronRotateStyle,
	MOTION,
	useMountedCollapsible,
} from "../ui/motion";
import { RowGlide } from "../ui/row-glide";
import { Spinner } from "../ui/spinner";
import {
	activitySummaryLabel,
	runningActivityLabel,
	workDurationText,
} from "./chat-activity-labels";
import { ChatDisclosureRow } from "./chat-disclosure-row";
import {
	type ChatExpansion,
	chatThinkingExpansionKey,
	chatToolExpansionKey,
} from "./chat-expansion";
import type { ChatWorkPreferences } from "./chat-message-types";
import {
	ChatReadingFont,
	createReadingIconAlignment,
	readingTextStyle,
} from "./chat-reading-font";
import {
	ChatStickyWork,
	ChatWorkCollapseFooter,
	type ChatStickyWorkEntry,
} from "./chat-sticky-work";
import { ChatThinkingActivity } from "./chat-thinking-activity";
import { ChatToolActivity } from "./chat-tool-activity";

const ACTIVITY_MOUNT_BATCH_SIZE = 12;

export interface ChatActivityGroupProps {
	/** A run of thinking and tool calls between two texts of a reply. */
	activity: () => AssistantActivity[];
	messageId: () => string;
	/** The group's key in the chat: its reply and its first item. */
	expansionKey: () => string;
	/** A text follows the group: a finished group may then fold. */
	followedByText: () => boolean;
	/** The turn's work time, on the reply's first group only. */
	durationMs: () => number | undefined;
	expansion: ChatExpansion;
	preferences: () => ChatWorkPreferences;
	/** Enables pinned header & bottom collapse when rendered without `WorkedRegion`. */
	topLevel?: boolean;
	/** The message row that contains this activity group. */
	scrollRow?: ChatStickyWorkEntry["scrollRow"];
}

/**
 * A run of thinking and tool calls under one header (the WebUI's
 * `AssistantActivityView`): while it runs, what it does now and a spinner;
 * once done, how long the turn worked and what the group did. A group a text
 * follows starts folded when finished work folds, and folds when that text
 * arrives, unless the user opened one of its tools.
 */
export function ChatActivityGroup(props: ChatActivityGroupProps) {
	const { activity, expansion } = props;
	const stickyWork = ChatStickyWork();
	const readingFont = ChatReadingFont();
	const iconAlignment = createReadingIconAlignment();
	let container: ViewRef | undefined;
	let region: ViewRef | undefined;
	const groupKey = computed(() => `${props.expansionKey()}:group`);
	const running = computed(() =>
		activity().some((item) => item.status === "running"),
	);
	const collapse = computed(
		() => props.preferences().collapseCompletedActivity,
	);
	const open = computed(() =>
		expansion.isOpen(
			groupKey(),
			shouldInitiallyOpenAssistantActivity({
				followedByText: props.followedByText(),
				collapseCompletedActivity: collapse(),
			}) ||
				expansion.hasUserExpandedActivity(
					props.messageId(),
					props.expansionKey(),
					activity(),
				),
		),
	);
	const showBody = useMountedCollapsible(open, groupKey);
	const mountLimit = linkedSignal<number | null>(() => {
		groupKey();
		return null;
	});
	// Mount each batch inside the clip first; animate its measured height in a
	// separate commit so list relayout cannot replace the reveal with a jump.
	const revealHeight = linkedSignal<number | undefined>(() => {
		groupKey();
		return undefined;
	});
	const bodyVisible = computed(() => open() && revealHeight() !== 0);
	let measuredBodyHeight = 0;
	const animateReveal = () => {
		if (!reduceMotion()) {
			region?.animateLayout({ type: "spring", ...MOTION.spring.smooth });
		}
	};
	const revealMeasuredBody = (height: number) => {
		measuredBodyHeight = height;
		if (height <= 0 || !open() || revealHeight() === undefined) return;
		// Once all rows are measured, return to natural height for nested details.
		const next = mountLimit() === null ? undefined : height;
		if (revealHeight() === next) return;
		animateReveal();
		revealHeight.set(next);
	};
	const renderedActivities = () => {
		const items = activity();
		const limit = mountLimit();
		return limit === null ? items : items.slice(0, limit);
	};
	effect(() => {
		if (!showBody()) measuredBodyHeight = 0;
	});
	effect(() => {
		const limit = mountLimit();
		if (!bodyVisible() || limit === null) return;
		// Leave a frame for the current batch to commit before mounting more rows.
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				const total = activity().length;
				if (total <= limit) {
					mountLimit.set(null);
					if (untracked(open) && untracked(revealHeight) !== undefined) {
						animateReveal();
						revealHeight.set(undefined);
					}
					return;
				}
				const next = limit + ACTIVITY_MOUNT_BATCH_SIZE;
				mountLimit.set(next < total ? next : null);
			});
		});
		return () => cancelAnimationFrame(frame);
	});
	const bodyHeight = linkedSignal(() => {
		groupKey();
		showBody();
		return 0;
	});
	const tall = computed(() => {
		if (!props.topLevel) return false;
		const viewport = stickyWork.viewportHeight();
		return open() && viewport > 0 && bodyHeight() > viewport;
	});
	// 正文到达时若用户手动展开过思考过程、工具或该活动组，不强行折叠抽走正在阅读的内容。
	let previous: { key: string; eligible: boolean } | undefined;
	effect(() => {
		const key = groupKey();
		const eligible = props.followedByText() && collapse();
		const before = previous;
		previous = { key, eligible };
		if (before?.key !== key) return;
		if (!shouldAutoCollapseAssistantActivity(before.eligible, eligible)) return;
		untracked(() => {
			if (
				!expansion.hasUserExpandedActivity(
					props.messageId(),
					props.expansionKey(),
					activity(),
				)
			) {
				animateReveal();
				expansion.setOpen(key, false);
			}
		});
	});
	const duration = computed(() => {
		const durationMs = props.durationMs();
		return !running() &&
			props.preferences().showWorkDuration &&
			durationMs !== undefined
			? workDurationText(durationMs)
			: "";
	});
	const hasDuration = computed(() => duration() !== "");
	const label = computed(() =>
		running()
			? runningActivityLabel(activity())
			: activitySummaryLabel(summarizeAssistantActivity(activity())),
	);
	const collapseGroup = () => {
		animateReveal();
		expansion.setOpen(groupKey(), false);
		expansion.collapseActivityDetails(
			props.messageId(),
			activity(),
			props.expansionKey(),
		);
	};
	const stickyEntry: ChatStickyWorkEntry = {
		key: groupKey,
		scrollRow: props.scrollRow,
		containerRef: () => container,
		label,
		duration,
		running,
		collapse: collapseGroup,
	};
	effect(() => {
		if (!tall()) return;
		const unregister = untracked(() => stickyWork.register(stickyEntry));
		return () => untracked(unregister);
	});
	return (
		<View
			ref={(node) => {
				container = node;
			}}
			testID="chat-activity"
			class="mt-0.5 mb-1 w-full"
		>
			<ChatDisclosureRow
				testID="chat-activity-toggle"
				class="min-h-7"
				expanded={open()}
				disclosureKey={groupKey()}
				onPress={() => {
					if (open()) {
						collapseGroup();
					} else {
						if (showBody()) {
							animateReveal();
							if (mountLimit() === null) {
								revealHeight.set(undefined);
							} else if (revealHeight() === 0 && measuredBodyHeight > 0) {
								revealHeight.set(measuredBodyHeight);
							}
						} else {
							measuredBodyHeight = 0;
							mountLimit.set(
								activity().length > ACTIVITY_MOUNT_BATCH_SIZE
									? ACTIVITY_MOUNT_BATCH_SIZE
									: null,
							);
							revealHeight.set(reduceMotion() ? undefined : 0);
						}
						expansion.setOpen(groupKey(), true);
					}
				}}
			>
				<View
					class="shrink-0 items-center justify-center"
					style={[iconAlignment.style(), chevronRotateStyle(open(), 0, 90)]}
				>
					<Icon name="ChevronRight" size={14} />
				</View>
				<View class="min-w-0 flex-1 flex-row items-center">
					{() =>
						hasDuration() ? (
							<View class="shrink-0 flex-row items-center">
								<Text
									class="font-sans font-medium leading-snug text-foreground/75"
									style={readingTextStyle(readingFont())}
								>
									{() => t("chat.workDuration", { duration: duration() })}
								</Text>
								<Text
									class="mx-1 font-sans leading-snug text-muted-foreground/60"
									style={readingTextStyle(readingFont())}
								>
									·
								</Text>
							</View>
						) : null
					}
					<Text
						class="min-w-0 flex-1 truncate font-sans font-medium leading-snug text-muted-foreground"
						style={readingTextStyle(readingFont())}
						onTextLayout={iconAlignment.onTextLayout}
					>
						{label}
					</Text>
				</View>
				{() =>
					running() ? (
						<View class="shrink-0" style={iconAlignment.style()}>
							<Spinner size={14} />
						</View>
					) : null
				}
			</ChatDisclosureRow>
			<View
				ref={(node) => {
					region = node;
				}}
				class="-mx-1 overflow-hidden"
				accessibilityElementsHidden={!bodyVisible()}
				style={{
					height: open() ? revealHeight() : 0,
					pointerEvents: bodyVisible() ? undefined : "none",
				}}
			>
				{() =>
					showBody() ? (
						<View
							class="shrink-0 px-1 pt-0.5"
							onLayout={({ bounds }) => revealMeasuredBody(bounds.size.height)}
						>
							<RowGlide
								class="gap-0.5"
								pillClass="-mx-1 rounded-(--pilo-radius-md) bg-hover"
								resetKey={groupKey}
								onLayout={
									props.topLevel
										? ({ bounds }) => {
												const next = bounds.size.height;
												if (Math.abs(untracked(bodyHeight) - next) >= 1) {
													bodyHeight.set(next);
													stickyWork.notifyLayout();
												}
											}
										: undefined
								}
							>
								{/* Kept by place and kind, as the reply's segments are. */}
								<Each
									of={renderedActivities()}
									key={(item, index) =>
										`${index}:${item.type === "thinking" ? "thinking" : "tool"}`
									}
								>
									{(item) =>
										untracked(item).type === "thinking" ? (
											<ChatThinkingActivity
												activity={item as () => ThinkingActivity}
												expansion={expansion}
												expansionKey={() =>
													chatThinkingExpansionKey(
														props.expansionKey(),
														item().id,
													)
												}
												showDuration={() =>
													props.preferences().showWorkDuration
												}
											/>
										) : (
											<ChatToolActivity
												activity={item as () => ToolCallActivity}
												expansion={expansion}
												expansionKey={() =>
													chatToolExpansionKey(props.messageId(), item().id)
												}
											/>
										)
									}
								</Each>
							</RowGlide>
							{props.topLevel ? (
								<ChatWorkCollapseFooter
									testID="chat-activity-collapse-bottom"
									parentOpen={open()}
									tall={tall()}
									entry={stickyEntry}
								/>
							) : null}
						</View>
					) : null
				}
			</View>
		</View>
	);
}

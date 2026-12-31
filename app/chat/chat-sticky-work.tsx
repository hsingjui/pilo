import {
	computed,
	context,
	effect,
	reduceMotion,
	Text,
	View,
	type ViewRef,
} from "nsh";

import { t } from "../state/i18n";
import { Icon } from "../ui/icon";
import {
	chevronRotateStyle,
	MOTION,
	useMountedCollapsible,
} from "../ui/motion";
import { Spinner } from "../ui/spinner";
import { ChatDisclosureRow } from "./chat-disclosure-row";
import type { ChatDisclosureScrollRow } from "./chat-expansion";
import {
	ChatReadingFont,
	createReadingIconAlignment,
	readingTextStyle,
} from "./chat-reading-font";
import { ConversationColumn } from "./conversation-column";

/** An expanded non-compact work section taller than the chat viewport. */
export interface ChatStickyWorkEntry {
	/** Stable disclosure key in `ChatExpansion`. */
	key: () => string;
	/** Message row containing this section, used to locate its inline header. */
	scrollRow?: () => ChatDisclosureScrollRow | undefined;
	/** Outer work container (from inline header through the bottom collapse row). */
	containerRef: () => ViewRef | undefined;
	/** Summary label shown in the pinned header. */
	label: () => string;
	/** Optional duration prefix shown before `·` (top-level `ChatActivityGroup`). */
	duration?: () => string;
	/** Whether the work section is still running. */
	running?: () => boolean;
	/** Collapses this work section and any nested activity details. */
	collapse: () => void;
}

export interface ChatStickyWorkContextValue {
	/** Current height of the chat list viewport in points (0 when unknown). */
	viewportHeight: () => number;
	/** Registers a tall expanded work section; returns its cleanup function. */
	register: (entry: ChatStickyWorkEntry) => () => void;
	/** Re-measures pinned state after a tall section's layout changes. */
	notifyLayout: () => void;
}

const noopStickyWork: ChatStickyWorkContextValue = {
	viewportHeight: () => 0,
	register: () => () => {},
	notifyLayout: () => {},
};

/** Coordinates pinned headers for tall expanded work regions in `ChatMessages`. */
export const ChatStickyWork =
	context<ChatStickyWorkContextValue>(noopStickyWork);

function workScrollTarget(entry: ChatStickyWorkEntry) {
	const row = entry.scrollRow?.();
	const anchor = entry.containerRef();
	return row && anchor ? { row, anchor } : undefined;
}

/** Pinned top header rendered over the chat list while a tall work section scrolls past. */
export function ChatPinnedWorkBar(props: {
	entry: () => ChatStickyWorkEntry;
	offsetY: () => number;
	onBarHeight: (height: number) => void;
}) {
	const readingFont = ChatReadingFont();
	const iconAlignment = createReadingIconAlignment();
	const duration = () => props.entry().duration?.() ?? "";
	const running = () => props.entry().running?.() === true;

	return (
		<View
			testID="chat-pinned-work"
			class="pointer-events-none absolute inset-x-0 top-0 overflow-hidden"
			style={{ zIndex: 10 }}
		>
			<View
				class="pointer-events-none w-full"
				style={{ transform: [{ translateY: props.offsetY() }] }}
			>
				<ConversationColumn
					class="pointer-events-auto border-b border-border/60 bg-background py-1"
					onLayout={({ bounds }) => {
						if (bounds.size.height > 0) props.onBarHeight(bounds.size.height);
					}}
				>
					<ChatDisclosureRow
						testID="chat-pinned-work-toggle"
						class="min-h-7"
						expanded
						disclosureKey={props.entry().key()}
						scrollTarget={() => workScrollTarget(props.entry())}
						onPress={() => props.entry().collapse()}
					>
						<View
							class="shrink-0 items-center justify-center"
							style={[iconAlignment.style(), chevronRotateStyle(true, 0, 90)]}
						>
							<Icon name="ChevronRight" size={14} />
						</View>
						<View class="min-w-0 flex-1 flex-row items-center">
							{() =>
								duration() !== "" ? (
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
								{() => props.entry().label()}
							</Text>
						</View>
						{() =>
							running() ? (
								<View class="shrink-0" style={iconAlignment.style()}>
									<Spinner size={14} />
								</View>
							) : null
						}
						<Text class="shrink-0 font-sans text-xs text-muted-foreground/80">
							{() => t("chat.collapse")}
						</Text>
					</ChatDisclosureRow>
				</ConversationColumn>
			</View>
		</View>
	);
}

/** Bottom quick-collapse row rendered at the end of an expanded >1-screen work section. */
export function ChatWorkCollapseFooter(props: {
	testID?: string;
	parentOpen: boolean;
	tall: boolean;
	entry: ChatStickyWorkEntry;
}) {
	const readingFont = ChatReadingFont();
	const iconAlignment = createReadingIconAlignment();
	const visibility = computed(
		(previous: { key: string; open: boolean } | undefined) => {
			const key = props.entry.key();
			// Let the outer clip close around the footer when the whole group closes.
			if (!props.parentOpen && previous?.key === key) return previous;
			return { key, open: props.parentOpen && props.tall };
		},
	);

	const visible = computed(() => visibility().open);
	const showFooter = useMountedCollapsible(visible, props.entry.key);
	let region: ViewRef | undefined;
	let previous: { key: string; open: boolean } | undefined;
	effect(() => {
		const current = visibility();
		const before = previous;
		previous = current;
		if (!before || before.key !== current.key || before.open === current.open) {
			return;
		}
		if (!reduceMotion()) {
			region?.animateLayout({ type: "spring", ...MOTION.spring.smooth });
		}
	});

	return (
		<View
			ref={(node) => {
				region = node;
			}}
			class="overflow-hidden"
			accessibilityElementsHidden={!visible()}
			style={{
				height: visible() ? undefined : 0,
				pointerEvents: visible() ? undefined : "none",
			}}
		>
			{() =>
				showFooter() ? (
					<View class="mt-1 shrink-0 border-t border-border/40 pt-1">
						<ChatDisclosureRow
							testID={props.testID}
							expanded
							disclosureKey={props.entry.key()}
							scrollTarget={() => workScrollTarget(props.entry)}
							onPress={() => props.entry.collapse()}
						>
							<View
								class="shrink-0 items-center justify-center"
								style={iconAlignment.style()}
							>
								<Icon name="ChevronUp" size={14} />
							</View>
							<Text
								class="min-w-0 flex-1 truncate font-sans font-medium leading-snug text-muted-foreground"
								style={readingTextStyle(readingFont())}
								onTextLayout={iconAlignment.onTextLayout}
							>
								{() => t("chat.collapseWorkActivity")}
							</Text>
						</ChatDisclosureRow>
					</View>
				) : null
			}
		</View>
	);
}

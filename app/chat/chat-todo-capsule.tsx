import {
	cleanup,
	computed,
	createMotion,
	reduceMotion,
	Scroll,
	signal,
	Text,
	token,
	View,
	windowSize,
} from "nsh";

import {
	buildChatTodoProgress,
	latestTurnChatTodoSource,
	type ChatTodoProgress,
	type ChatTodoTurnSource,
} from "@shared/chat/chat-todos";

import { t } from "../state/i18n";
import type { ChatTranscriptState } from "../state/chat-transcript-store";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { insetFocusOutline } from "../ui/focus-ring-style";
import { Icon } from "../ui/icon";
import { chevronRotateStyle, MOTION, tactileTransition } from "../ui/motion";
import { Popover } from "../ui/popover";
import { scrollbarLook, scrollbarTheme } from "../ui/scrollbar";
import { styleVar } from "../ui/theme-style";
import { ChatTodoList } from "./chat-todo-list";

type TodoSnapshot = {
	source: ChatTodoTurnSource;
	progress: ChatTodoProgress;
	fingerprint: string;
};

/** The latest turn's tasks above the composer, independent of tool rows. */
export function ChatTodoCapsule(props: {
	sessionKey: string;
	transcript: () => ChatTranscriptState;
	running: () => boolean;
}) {
	const dismissed = signal<string | null>(null);
	const snapshot = computed((previous: TodoSnapshot | null | undefined) => {
		const { sessionKey, status, conversation, historyPrefix } =
			props.transcript();
		if (
			sessionKey !== props.sessionKey ||
			status !== "ready" ||
			!conversation
		) {
			return null;
		}
		const source = latestTurnChatTodoSource([
			historyPrefix,
			conversation.messages,
		]);
		const { turnId, items } = source;
		if (!items?.length) return null;
		// Text streaming does not change the latest successful todo tool's items.
		if (previous?.source.turnId === turnId && previous.source.items === items) {
			return previous;
		}
		return {
			source,
			progress: buildChatTodoProgress(items),
			fingerprint: JSON.stringify([turnId, items]),
		};
	});
	const visible = computed(() => {
		const todo = snapshot();
		if (
			!todo ||
			todo.fingerprint === dismissed() ||
			(todo.progress.complete && !props.running())
		) {
			return null;
		}
		return todo;
	});

	return (
		<If when={visible()}>
			{(todo) => {
				const expanded = signal(false);
				const capsuleWidth = signal<number | undefined>(undefined);
				const popupWidth = () => {
					const width = capsuleWidth();
					if (width === undefined) return undefined;
					return Math.min(width, Math.max(0, windowSize().width - 16));
				};
				const progress = () => todo().progress;
				const complete = () => progress().complete;
				const statusIcon = computed(() => {
					if (complete())
						return { name: "CircleCheck", color: "status-success" } as const;
					if (progress().counts.inProgress > 0)
						return { name: "CircleDot", color: "primary" } as const;
					return { name: "ListTodo", color: "muted-foreground" } as const;
				});
				const count = () =>
					`${progress().counts.completed}/${progress().counts.total}`;
				const current = () =>
					complete()
						? t("chat.todoAllCompleted")
						: (progress().current?.text ?? t("chat.todos"));
				const enterMotion = createMotion({
					enter: reduceMotion()
						? {
								keyframes: { opacity: [0, 1] },
								duration: 80,
								easing: MOTION.easing.standardTuple,
							}
						: {
								keyframes: { opacity: [0, 1], translateY: [6, 0] },
								duration: MOTION.duration.surfaceIn,
								easing: MOTION.easing.standardTuple,
							},
				});
				cleanup(() => enterMotion.stop());
				return (
					<View
						testID="chat-todo-capsule"
						onLayout={({ bounds }) => capsuleWidth.set(bounds.size.width)}
						class={classNames(
							"mb-1.5 w-full min-w-0 shrink-0 overflow-hidden rounded-xl border bg-muted",
							complete() ? "border-status-success/30" : "border-border/60",
						)}
						style={[enterMotion.style, tactileTransition("border-color")]}
					>
						<View class="min-h-10 min-w-0 flex-row items-center">
							<Popover
								class="min-w-0 flex-1"
								open={expanded()}
								onOpenChange={({ open }) => expanded.set(open)}
								placement="top"
								align="start"
								offset={6}
								margin={8}
								popupClass={classNames(
									"min-w-0 overflow-hidden rounded-xl bg-(--pilo-menu-background) p-0",
									complete() ? "border-status-success/30" : "border-border/70",
								)}
								popupStyle={{
									boxShadow: styleVar("pilo-menu-shadow"),
									width: popupWidth(),
								}}
								popupStartingStyle={
									reduceMotion()
										? undefined
										: { transform: [{ scale: 0.98 }, { translateY: 4 }] }
								}
								trigger={
									<View
										role="button"
										class="min-h-10 min-w-0 flex-row items-center gap-2 rounded-l-xl py-1.5 pl-3 pr-1.5 hover:bg-hover/60"
										style={tactileTransition("background-color")}
										focusVisibleStyle={insetFocusOutline(token("ring"))}
										accessibilityLabel={t(
											expanded() ? "chat.todoCollapse" : "chat.todoExpand",
										)}
										accessibilityValue={{ text: `${count()} · ${current()}` }}
									>
										<Icon
											name={statusIcon().name}
											size={14}
											color={token(statusIcon().color)}
										/>
										<View
											class={classNames(
												"shrink-0 rounded-full px-1.5 py-0.5",
												complete()
													? "bg-status-success/15"
													: "bg-background/60",
											)}
											style={tactileTransition("background-color")}
										>
											<Text
												class={classNames(
													"font-mono text-[11px] font-medium tabular-nums",
													complete()
														? "text-status-success"
														: "text-muted-foreground",
												)}
											>
												{count}
											</Text>
										</View>
										<Text class="min-w-0 flex-1 truncate font-sans text-xs font-medium text-foreground/90">
											{current}
										</Text>
										<View
											class="shrink-0 items-center justify-center"
											style={chevronRotateStyle(expanded(), 0, 180)}
										>
											<Icon
												name="ChevronUp"
												size={14}
												color={token("muted-foreground")}
											/>
										</View>
									</View>
								}
							>
								<Scroll
									testID="chat-todo-popover"
									class="min-h-0"
									contentClass="px-3 py-2.5"
									style={{
										maxHeight: Math.min(
											280,
											Math.round(windowSize().height * 0.4),
										),
									}}
									bounces={false}
									scrollbar={scrollbarTheme({ vertical: scrollbarLook() })}
								>
									<ChatTodoList items={() => progress().items} />
								</Scroll>
							</Popover>
							<Button
								variant="ghost"
								size="icon"
								class="mr-1 size-8 shrink-0"
								accessibilityLabel={t("chat.todoDismiss")}
								onPress={() => {
									expanded.set(false);
									dismissed.set(todo().fingerprint);
								}}
							>
								<Icon name="X" size={14} color={token("muted-foreground")} />
							</Button>
						</View>
					</View>
				);
			}}
		</If>
	);
}

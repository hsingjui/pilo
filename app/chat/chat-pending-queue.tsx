import {
	type Accessor,
	cleanup,
	computed,
	createMotion,
	effect,
	reduceMotion,
	Scroll,
	Text,
	token,
	untracked,
	View,
	windowSize,
} from "nsh";

import type { ComposerStore } from "../composer/composer-store";
import { t } from "../state/i18n";
import type { ChatQueueStore } from "../state/chat-queue-store";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { Icon } from "../ui/icon";
import { MOTION } from "../ui/motion";
import { scrollbarLook } from "../ui/scrollbar";
import { textTooltip, Tooltip } from "../ui/tooltip";

export interface ChatPendingQueueProps {
	queue: ChatQueueStore;
	composer: ComposerStore;
	sessionKey: Accessor<string | null>;
	/** Extra disabled condition. */
	disabled?: Accessor<boolean>;
}

/**
 * Pending `steer` / `follow_up` messages queued during an active turn, with
 * retrieve-to-edit and interrupt-and-send-now actions.
 */
export function ChatPendingQueue(props: ChatPendingQueueProps) {
	const items = () => props.queue.items(props.sessionKey());
	const actionsDisabled = () => {
		const key = props.sessionKey();
		return (
			!key ||
			Boolean(props.disabled?.()) ||
			!props.queue.canMutate(key) ||
			props.composer.state().sending ||
			props.composer.readOnly() ||
			props.composer.compacting()
		);
	};
	const scrollMaxHeight = () => Math.min(240, windowSize().height / 4);
	const hasItems = computed(() => items().length > 0);
	const visibleSessions = computed(() => {
		const key = props.sessionKey();
		return key && hasItems() ? [key] : [];
	});
	let lastSessionKey = untracked(props.sessionKey);
	let hadItems = untracked(hasItems);

	effect(() => {
		const key = props.sessionKey();
		if (key !== lastSessionKey) {
			lastSessionKey = key;
			hadItems = untracked(hasItems);
		}
	});

	return (
		<Each of={visibleSessions()}>
			{(sessionKey) => {
				const sessionAtMount = untracked(sessionKey);
				const sessionItems = () => props.queue.items(sessionAtMount);
				const animatePanel =
					sessionAtMount === lastSessionKey && !hadItems && !reduceMotion();
				lastSessionKey = sessionAtMount;
				hadItems = true;
				const seenItemKeys = new Set(
					untracked(sessionItems).map((entry) => entry.key),
				);
				const panelMotion = animatePanel
					? createMotion({
							initial: { opacity: 0, translateY: 6, scale: 0.99 },
							enter: {
								keyframes: {
									opacity: [0, 1],
									translateY: [6, 0],
									scale: [0.99, 1],
								},
								duration: MOTION.duration.modalIn,
								easing: MOTION.easing.springOutTuple,
							},
						})
					: null;
				cleanup(() => {
					panelMotion?.stop();
					if (untracked(props.sessionKey) === sessionAtMount) {
						hadItems = false;
					}
				});
				return (
					<View
						testID="chat-pending-queue"
						class="mb-1 w-full min-w-0 shrink-0 overflow-hidden rounded-xl border border-border/60 bg-muted"
						style={panelMotion?.style}
					>
						<View class="flex-row items-center justify-between border-b border-border/40 px-3 py-1.5">
							<Text
								role="header"
								class="font-sans text-xs font-medium text-foreground/80"
							>
								{() => t("chat.pendingMessages")}
							</Text>
							<Text
								testID="chat-pending-queue-count"
								class="min-w-7 shrink-0 text-center font-sans text-xs tabular-nums text-muted-foreground"
							>
								{() => String(sessionItems().length)}
							</Text>
						</View>
						<Scroll
							class="min-h-0"
							style={{ maxHeight: scrollMaxHeight() }}
							bounces={false}
							scrollbar={{ vertical: scrollbarLook() }}
						>
							<Each of={sessionItems()} key={(entry) => entry.key}>
								{(entry, index) => {
									const entryKey = untracked(entry).key;
									const isNewItem = !seenItemKeys.has(entryKey);
									seenItemKeys.add(entryKey);
									const rowMotion =
										isNewItem && !reduceMotion()
											? createMotion({
													initial: { opacity: 0, translateY: 6 },
													enter: {
														keyframes: { opacity: [0, 1], translateY: [6, 0] },
														duration: MOTION.duration.modalIn,
														easing: MOTION.easing.springOutTuple,
													},
												})
											: null;
									if (rowMotion) cleanup(() => rowMotion.stop());
									const label = () => {
										const submission = entry().submission;
										return (
											submission.text ||
											t("chat.queuedImages", {
												count: submission.images.length,
											})
										);
									};
									return (
										<View
											testID={`chat-pending-item-${index()}`}
											class={classNames(
												"min-w-0 flex-row items-center gap-2 px-3 py-2",
												index() > 0 && "border-t border-border/30",
											)}
											style={rowMotion?.style}
										>
											<Text class="shrink-0 font-sans text-[11px] text-muted-foreground">
												{() =>
													t(
														entry().kind === "steer"
															? "chat.adjust"
															: "chat.queuedFollowUp",
													)
												}
											</Text>
											<View
												class="w-0 min-w-0 flex-1"
												tooltip={
													<Tooltip class="max-w-96" delay={300} margin={12}>
														<Text class="font-sans text-xs">{label}</Text>
													</Tooltip>
												}
											>
												<Text class="truncate font-sans text-xs text-foreground/80">
													{label}
												</Text>
											</View>
											<View class="shrink-0 flex-row items-center gap-1">
												<Button
													testID={`chat-pending-edit-${index()}`}
													variant="ghost"
													size="icon"
													class="size-7 rounded-md"
													accessibilityLabel={t("chat.retrieveEdit")}
													tooltip={textTooltip(() => t("chat.retrieveEdit"))}
													disabled={actionsDisabled() || entry().id === null}
													onPress={() => {
														const id = entry().id;
														if (id !== null) {
															void props.queue.change(
																props.composer,
																id,
																"edit",
															);
														}
													}}
												>
													<Icon
														name="Pencil"
														size={14}
														color={token("muted-foreground")}
													/>
												</Button>
												<Button
													testID={`chat-pending-send-now-${index()}`}
													variant="ghost"
													size="icon"
													class="size-7 rounded-md hover:bg-destructive/10"
													accessibilityLabel={t("chat.interruptSend")}
													tooltip={textTooltip(() => t("chat.interruptSend"))}
													disabled={actionsDisabled() || entry().id === null}
													onPress={() => {
														const id = entry().id;
														if (id !== null) {
															void props.queue.change(
																props.composer,
																id,
																"send_now",
															);
														}
													}}
												>
													<Icon
														name="Zap"
														size={14}
														color={token("destructive")}
													/>
												</Button>
												<Button
													testID={`chat-pending-remove-${index()}`}
													variant="ghost"
													size="icon"
													class="size-7 rounded-md"
													accessibilityLabel={t("chat.removeQueuedMessage")}
													tooltip={textTooltip(() =>
														t("chat.removeQueuedMessage"),
													)}
													disabled={actionsDisabled() || entry().id === null}
													onPress={() => {
														const id = entry().id;
														if (id !== null) {
															void props.queue.change(
																props.composer,
																id,
																"remove",
															);
														}
													}}
												>
													<Icon
														name="X"
														size={14}
														color={token("muted-foreground")}
													/>
												</Button>
											</View>
										</View>
									);
								}}
							</Each>
						</Scroll>
					</View>
				);
			}}
		</Each>
	);
}

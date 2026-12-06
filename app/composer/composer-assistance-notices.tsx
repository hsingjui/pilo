import { Text, token, View } from "nsh";

import { t } from "../state/i18n";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import type { createComposerEnhancement } from "./composer-enhancement";

export function ComposerAssistanceNotices(props: {
	enhancement: ReturnType<typeof createComposerEnhancement>;
	predictionUnavailable: () => boolean;
	onDismissPrediction?: () => void;
	onUndo?: () => void;
	touch?: boolean;
}) {
	const { enhancement } = props;
	return (
		<>
			{() =>
				enhancement.canUndo() ? (
					<View
						testID="chat-composer-enhance-undo"
						class="mb-2 min-w-0 flex-row items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted px-3 py-1.5"
					>
						<View class="min-w-0 flex-row items-center gap-2">
							<Icon
								name="PencilSparkles"
								size={13}
								color={token("muted-foreground")}
							/>
							<Text class="shrink font-sans text-xs text-muted-foreground">
								{() => t("chat.enhancedDraftNotice")}
							</Text>
						</View>
						<View class="flex-row items-center gap-1">
							<Button
								testID="chat-composer-enhance-undo-action"
								variant="ghost"
								size="sm"
								class={props.touch ? "min-h-11 px-2" : "h-6 px-2"}
								onPress={props.onUndo ?? enhancement.undo}
							>
								<Text class="font-sans text-xs font-medium text-foreground">
									{() => t("chat.undoEnhancePrompt")}
								</Text>
							</Button>
							<Button
								variant="ghost"
								size="icon"
								class={props.touch ? "size-11 shrink-0" : "size-6"}
								accessibilityLabel={t("common.close")}
								onPress={enhancement.dismissUndo}
							>
								<Icon name="X" size={13} color={token("muted-foreground")} />
							</Button>
						</View>
					</View>
				) : null
			}
			{() =>
				props.predictionUnavailable() ? (
					<View
						testID="chat-composer-suggestion-unavailable"
						role="alert"
						class="mb-2 min-w-0 flex-row items-center gap-2.5 rounded-xl border border-border/60 bg-muted py-0.5 pl-3 pr-1.5"
					>
						<Icon
							name="TriangleAlert"
							class="shrink-0"
							size={14}
							color={token("status-warning")}
						/>
						<Text class="min-w-0 flex-1 py-1 font-sans text-xs leading-5 text-muted-foreground">
							{t("settings.nextPromptUnavailable")}
						</Text>
						<Button
							variant="ghost"
							size="icon"
							class={props.touch ? "size-11 shrink-0" : "-my-1 size-7 shrink-0"}
							accessibilityLabel={t("common.close")}
							onPress={props.onDismissPrediction}
						>
							<Icon name="X" size={14} color={token("muted-foreground")} />
						</Button>
					</View>
				) : null
			}
		</>
	);
}

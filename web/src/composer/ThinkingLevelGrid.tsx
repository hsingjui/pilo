import type { PiThinkingLevel } from "@shared/api/pi-runtime-types";
import { piThinkingLevelLabel } from "@shared/pi-model-selection";
import { Loader2, Star } from "lucide-react";

import { t } from "../../../app/state/i18n";

export interface ThinkingLevelGridProps {
	touchLayout: boolean;
	thinkingLevels: readonly PiThinkingLevel[];
	activeThinking: PiThinkingLevel | null;
	defaultThinking?: PiThinkingLevel | null;
	canToggleDefault?: boolean;
	defaultDisabled?: boolean;
	thinkingPending: boolean;
	configReady: boolean;
	disabled: boolean;
	onSelectThinking: (level: PiThinkingLevel) => void;
	onToggleDefaultThinking?: (level: PiThinkingLevel) => Promise<void> | void;
}

export function ThinkingLevelGrid({
	touchLayout,
	thinkingLevels,
	activeThinking,
	defaultThinking = null,
	canToggleDefault = false,
	defaultDisabled,
	thinkingPending,
	configReady,
	disabled,
	onSelectThinking,
	onToggleDefaultThinking,
}: ThinkingLevelGridProps) {
	const toggleDefault = canToggleDefault ? onToggleDefaultThinking : undefined;
	return (
		<div
			className={`shrink-0 border-t border-border/60 ${
				touchLayout ? "px-3 pt-3 pb-1" : "px-2.5 pt-2.5 pb-2"
			}`}
		>
			<div className="mb-2 flex items-center gap-2">
				<span className="text-sm leading-tight font-medium text-muted-foreground">
					{t("chat.reasoning")}
				</span>
				{thinkingPending ? (
					<Loader2 className="size-3.5 animate-spin text-muted-foreground" />
				) : null}
			</div>
			{thinkingLevels.length === 0 ? (
				<div className="py-2 text-sm leading-tight text-muted-foreground">
					{configReady ? t("chat.noReasoning") : t("chat.readingReasoning")}
				</div>
			) : (
				<div
					className="grid gap-1"
					style={{
						gridTemplateColumns: `repeat(${Math.min(toggleDefault ? 2 : 4, thinkingLevels.length)}, minmax(0, 1fr))`,
					}}
				>
					{thinkingLevels.map((level) => {
						const active = level === activeThinking;
						const isDefault = level === defaultThinking;
						const label = piThinkingLevelLabel(level);
						return (
							<div key={level} className="flex min-w-0 items-stretch gap-0.5">
								<button
									type="button"
									disabled={disabled}
									onClick={() => onSelectThinking(level)}
									aria-pressed={active}
									className={`inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-(--pilo-sheet-item-radius) px-2 text-sm leading-tight transition-colors focus-visible:ring-1 focus-visible:ring-ring/60 ${
										toggleDefault ? "justify-start" : "justify-center"
									} ${touchLayout ? "min-h-11" : "min-h-8 text-xs"} ${
										active
											? "bg-secondary font-medium text-foreground"
											: "font-normal text-popover-foreground hover:bg-hover active:bg-hover"
									}`}
								>
									<span className="notranslate truncate" translate="no">
										{label}
									</span>
									{!toggleDefault && isDefault ? (
										<Star
											className="size-2.5 shrink-0 text-muted-foreground"
											fill="currentColor"
											aria-hidden="true"
										/>
									) : null}
								</button>
								{toggleDefault ? (
									<button
										type="button"
										disabled={defaultDisabled ?? disabled}
										onClick={() => void toggleDefault(level)}
										aria-label={t("chat.scopeDefaultThinkingLabel", {
											level: label,
										})}
										aria-pressed={isDefault}
										title={t(
											isDefault
												? "chat.scopeDefaultThinkingActive"
												: "chat.scopeDefaultThinking",
										)}
										className={`grid shrink-0 cursor-pointer place-items-center rounded-(--pilo-sheet-item-radius) text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-45 ${
											touchLayout ? "w-11" : "w-8"
										}`}
									>
										<Star
											className="size-3.5"
											fill={isDefault ? "currentColor" : "none"}
											aria-hidden="true"
										/>
									</button>
								) : null}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

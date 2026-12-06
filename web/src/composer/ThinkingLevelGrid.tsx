import type { PiThinkingLevel } from "@shared/api/pi-runtime-types";
import { piThinkingLevelLabel } from "@shared/pi-model-selection";
import { Loader2 } from "lucide-react";

import { t } from "../../../app/state/i18n";

export interface ThinkingLevelGridProps {
	touchLayout: boolean;
	thinkingLevels: readonly PiThinkingLevel[];
	activeThinking: PiThinkingLevel | null;
	thinkingPending: boolean;
	configReady: boolean;
	disabled: boolean;
	onSelectThinking: (level: PiThinkingLevel) => void;
}

export function ThinkingLevelGrid({
	touchLayout,
	thinkingLevels,
	activeThinking,
	thinkingPending,
	configReady,
	disabled,
	onSelectThinking,
}: ThinkingLevelGridProps) {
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
						gridTemplateColumns: `repeat(${Math.min(4, thinkingLevels.length)}, minmax(0, 1fr))`,
					}}
				>
					{thinkingLevels.map((level) => {
						const active = level === activeThinking;
						return (
							<button
								key={level}
								type="button"
								disabled={disabled}
								onClick={() => onSelectThinking(level)}
								className={`inline-flex w-full cursor-pointer items-center justify-center rounded-(--pilo-sheet-item-radius) px-2 text-sm leading-tight transition-colors ${
									touchLayout ? "min-h-11" : "min-h-8 text-xs"
								} ${
									active
										? "bg-secondary font-medium text-foreground"
										: "font-normal text-popover-foreground hover:bg-hover active:bg-hover"
								}`}
							>
								<span className="notranslate truncate" translate="no">
									{piThinkingLevelLabel(level)}
								</span>
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

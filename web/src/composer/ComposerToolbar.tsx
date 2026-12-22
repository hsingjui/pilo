import type { PiModel, PiThinkingLevel } from "@shared/api/pi-runtime-types";
import type { ChatSessionRuntimeState } from "@shared/chat/session-stats";
import type {
	ProjectModelScope,
	ProjectScopedModel,
} from "@shared/project-model-scope";
import {
	ArrowUp,
	AtSign,
	Check,
	ImagePlus,
	Loader2,
	Paperclip,
	Plus,
	Square,
	WandSparkles,
	Zap,
} from "lucide-react";
import { useState } from "react";

import { t } from "../../../app/state/i18n";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui";
import { ComposerContextUsage } from "./ComposerContextUsage";
import { ComposerRunConfig } from "./ComposerRunConfig";
import { SendModePicker } from "./SendModePicker";
import type { WebSendMode } from "./web-composer-controller";

export interface ComposerToolbarProps {
	locked: boolean;
	effectiveDisabled: boolean;
	sending: boolean;
	enhancing: boolean;
	enhanceEnabled: boolean;
	hasDraftText: boolean;
	ghostSuggestion?: string | null;
	onAdoptSuggestion?: () => void;
	isRunning: boolean;
	sendMode: WebSendMode;
	primaryIsStop: boolean;
	primaryDisabled: boolean;
	showDedicatedStop: boolean;
	onAddFiles: (files: File[]) => void;
	onTriggerInlineMention: () => void;
	availableModels: readonly PiModel[];
	scopeModels: readonly PiModel[];
	scope: ProjectModelScope | null;
	scopeReady: boolean;
	catalogLoading: boolean;
	savingScope: boolean;
	catalogError: string | null;
	activeModel: PiModel | null;
	activeThinking: PiThinkingLevel | null;
	thinkingLevels: readonly PiThinkingLevel[];
	configReady: boolean;
	sessionUsage: ChatSessionRuntimeState | null;
	compacting: boolean;
	pendingCompact: boolean;
	onSelectModel: (model: PiModel) => void;
	onSelectThinking: (level: PiThinkingLevel) => void;
	onRefreshCatalog: () => Promise<void> | void;
	onSaveScope: (models: ProjectScopedModel[] | null) => Promise<void> | void;
	onCompactContext?: () => Promise<void> | void;
	onCancelPendingCompact?: () => void;
	onEnhanceDraft: () => void;
	onCancelEnhance: () => void;
	onChangeSendMode: (mode: WebSendMode) => void;
	onSend: () => void;
	onStop: () => void;
}

export function ComposerToolbar({
	locked,
	effectiveDisabled,
	sending,
	enhancing,
	enhanceEnabled,
	hasDraftText,
	ghostSuggestion = null,
	onAdoptSuggestion,
	isRunning,
	sendMode,
	primaryIsStop,
	primaryDisabled,
	showDedicatedStop,
	onAddFiles,
	onTriggerInlineMention,
	availableModels,
	scopeModels,
	scope,
	scopeReady,
	catalogLoading,
	savingScope,
	catalogError,
	activeModel,
	activeThinking,
	thinkingLevels,
	configReady,
	sessionUsage,
	compacting,
	pendingCompact,
	onSelectModel,
	onSelectThinking,
	onRefreshCatalog,
	onSaveScope,
	onCompactContext,
	onCancelPendingCompact,
	onEnhanceDraft,
	onCancelEnhance,
	onChangeSendMode,
	onSend,
	onStop,
}: ComposerToolbarProps) {
	const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
	const showAdoptSuggestion = !!ghostSuggestion && !!onAdoptSuggestion;
	return (
		<div
			data-chat-composer-toolbar=""
			className={`flex min-w-0 items-center gap-1 pt-0.5 max-[360px]:gap-0 ${
				locked
					? "justify-between border-t border-border/50 px-3 py-0.5"
					: "-ml-1"
			}`}
		>
			{/* Left: + menu, combined model · thinking trigger, context usage ring */}
			<div className="flex min-w-0 flex-1 items-center gap-0.5 max-[360px]:gap-0">
				{!locked ? (
					<DropdownMenu
						open={attachmentMenuOpen}
						onOpenChange={setAttachmentMenuOpen}
					>
						<DropdownMenuTrigger asChild disabled={effectiveDisabled}>
							<button
								type="button"
								// Wait for the tap to finish before menu focus can move the composer.
								onPointerDown={(event) => event.preventDefault()}
								onClick={() => setAttachmentMenuOpen((open) => !open)}
								aria-label={t("chat.addAttachment")}
								title={t("chat.addAttachment")}
								className="inline-flex size-(--pilo-ui-composer-control-size) shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground transition-[background-color,transform] duration-[var(--dur-1)] hover:bg-hover active:scale-[0.94] active:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40"
							>
								<Plus className="size-4" />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							side="top"
							align="start"
							sideOffset={8}
							className="min-w-[180px]"
						>
							{[
								{
									label: t("chat.addImage"),
									accept: "image/*",
									Icon: ImagePlus,
								},
								{ label: t("chat.addAttachment"), Icon: Paperclip },
							].map(({ label, accept, Icon }) => (
								<DropdownMenuItem
									key={label}
									asChild
									className="relative"
									onSelect={(event) => event.preventDefault()}
								>
									<label>
										<Icon className="size-4 shrink-0 text-muted-foreground" />
										<span>{label}</span>
										<input
											type="file"
											accept={accept}
											multiple
											tabIndex={-1}
											className="absolute inset-0 size-full cursor-pointer opacity-0"
											onChange={(event) => {
												const input = event.currentTarget;
												const files = Array.from(input.files ?? []);
												if (files.length === 0) return;
												input.value = "";
												onAddFiles(files);
												setAttachmentMenuOpen(false);
											}}
										/>
									</label>
								</DropdownMenuItem>
							))}
							<DropdownMenuItem onSelect={onTriggerInlineMention}>
								<AtSign className="size-4 shrink-0 text-muted-foreground" />
								<span>{t("common.files")}</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}

				<ComposerRunConfig
					models={availableModels}
					scopeModels={scopeModels}
					scope={scope}
					scopeReady={scopeReady}
					loading={catalogLoading}
					savingScope={savingScope}
					error={catalogError}
					activeModel={activeModel}
					activeThinking={activeThinking}
					thinkingLevels={thinkingLevels}
					configReady={configReady}
					disabled={effectiveDisabled}
					onSelectModel={onSelectModel}
					onSelectThinking={onSelectThinking}
					onRefresh={onRefreshCatalog}
					onSaveScope={onSaveScope}
				/>

				<ComposerContextUsage
					usage={sessionUsage}
					contextWindow={activeModel?.contextWindow}
					onCompact={onCompactContext}
					compactDisabled={effectiveDisabled || sending}
					compacting={compacting}
					pendingCompact={pendingCompact}
					onCancelPendingCompact={onCancelPendingCompact}
				/>
			</div>

			{/* Right: adopt suggestion, enhance prompt, send mode (running only), stop (running+text), primary circular send/stop */}
			{!locked ? (
				<div className="ml-auto flex shrink-0 items-center gap-0.5 max-[360px]:gap-0">
					{showAdoptSuggestion ? (
						<button
							type="button"
							data-keep-keyboard=""
							onPointerDown={(e) => e.preventDefault()}
							onClick={onAdoptSuggestion}
							aria-label={t("chat.adoptNextPrompt", {
								text: ghostSuggestion,
							})}
							title={t("chat.acceptNextPrompt")}
							className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 lg:min-h-7 lg:min-w-0"
						>
							<Check
								aria-hidden="true"
								className="hidden size-4 max-[400px]:block"
							/>
							<span className="max-[400px]:hidden">
								{t("chat.acceptNextPrompt")}
							</span>
						</button>
					) : null}
					{enhanceEnabled && (enhancing || !showAdoptSuggestion) ? (
						enhancing ? (
							<button
								type="button"
								data-keep-keyboard=""
								onPointerDown={(e) => e.preventDefault()}
								onClick={onCancelEnhance}
								aria-label={t("chat.cancelEnhancePrompt")}
								title={t("chat.cancelEnhancePrompt")}
								className="inline-flex size-(--pilo-ui-composer-control-size) shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[background-color,transform] duration-[var(--dur-1)] hover:bg-hover active:scale-[0.94]"
							>
								<Loader2 className="size-3.5 animate-spin" />
							</button>
						) : (
							<button
								type="button"
								data-keep-keyboard=""
								disabled={effectiveDisabled || !hasDraftText}
								onPointerDown={(e) => e.preventDefault()}
								onClick={onEnhanceDraft}
								aria-label={t("chat.enhancePrompt")}
								title={t("chat.enhancePrompt")}
								className="inline-flex size-(--pilo-ui-composer-control-size) shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[background-color,color,transform] duration-[var(--dur-1)] hover:bg-hover hover:text-foreground active:scale-[0.94] disabled:pointer-events-none disabled:opacity-40"
							>
								<WandSparkles className="size-4" />
							</button>
						)
					) : null}

					{isRunning ? (
						<SendModePicker
							sendMode={sendMode}
							onChange={onChangeSendMode}
							disabled={effectiveDisabled}
						/>
					) : null}

					{showDedicatedStop ? (
						<button
							type="button"
							onPointerDown={(e) => e.preventDefault()}
							onClick={onStop}
							aria-label={t("chat.stop")}
							title={t("chat.stop")}
							className="pilo-chip-enter group inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full lg:size-7"
						>
							<span className="inline-flex size-8 items-center justify-center rounded-full border border-border/80 bg-muted text-foreground transition-[background-color,border-color,transform] duration-[var(--dur-1)] hover:border-destructive/40 hover:bg-destructive/10 group-active:scale-[0.94] lg:size-7">
								<Square className="size-3 fill-current" />
							</span>
						</button>
					) : null}

					{/* Primary circular send/stop/interrupt button matching 10001 */}
					<button
						type="button"
						data-chat-composer-send=""
						data-keep-keyboard=""
						disabled={primaryDisabled}
						onPointerDown={(e) => e.preventDefault()}
						onClick={primaryIsStop ? onStop : onSend}
						aria-label={
							primaryIsStop
								? t("chat.stop")
								: sendMode === "send_now" && isRunning
									? t("chat.sendModeNowAction")
									: t("chat.send")
						}
						title={
							primaryIsStop
								? t("chat.stop")
								: sendMode === "send_now" && isRunning
									? t("chat.sendModeNowAction")
									: t("chat.send")
						}
						className="group inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:cursor-default lg:size-7"
					>
						<span
							className={`inline-flex size-8 items-center justify-center rounded-full transition-[background-color,transform] duration-[var(--dur-1)] ease-[var(--ease)] group-active:scale-[0.94] lg:size-7 ${
								primaryDisabled
									? "bg-muted-foreground text-primary-foreground"
									: primaryIsStop
										? "bg-muted text-foreground group-hover:bg-hover"
										: sendMode === "send_now" && isRunning
											? "bg-destructive text-destructive-foreground hover:opacity-90"
											: "bg-primary text-primary-foreground group-hover:bg-button-hover"
							}`}
						>
							{primaryIsStop ? (
								<Square className="size-3 fill-current" />
							) : sendMode === "send_now" && isRunning ? (
								<Zap className="size-4" strokeWidth={2.25} />
							) : (
								<ArrowUp className="size-4" strokeWidth={2.25} />
							)}
						</span>
					</button>
				</div>
			) : null}
		</div>
	);
}

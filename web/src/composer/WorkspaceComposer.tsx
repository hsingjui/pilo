import { useEffect, useRef, type ChangeEvent, type KeyboardEvent } from "react";

import type { PiThinkingLevel } from "@shared/api/pi-runtime-types";

import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type { ModelCatalogStore } from "../../../app/state/model-catalog";
import { useSignal } from "../reactive/react";
import type { WebComposerController } from "./web-composer-controller";

export interface WorkspaceComposerProps {
	composer: WebComposerController;
	runConfig: ChatRunConfigStore;
	catalog: ModelCatalogStore;
	disabled?: boolean;
}

const THINKING_LEVELS: readonly PiThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
];

export function WorkspaceComposer({
	composer,
	runConfig,
	catalog,
	disabled = false,
}: WorkspaceComposerProps) {
	const composerState = useSignal(composer.state);
	const runConfigState = useSignal(runConfig.state);
	const catalogState = useSignal(catalog.state);
	const running = useSignal(() => composer.running());
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
	}, [composerState.value]);

	const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			if (!disabled) {
				void composer.send();
			}
		}
	};

	const handleFilePick = (event: ChangeEvent<HTMLInputElement>) => {
		const files = event.target.files ? Array.from(event.target.files) : [];
		if (files.length > 0) {
			void composer.addFiles(files);
		}
		event.target.value = "";
	};

	const models = catalogState?.catalog?.models ?? [];
	const selectedModel = runConfigState?.model ?? null;
	const selectedModelKey = selectedModel
		? `${selectedModel.provider}/${selectedModel.id}`
		: "";
	const thinkingLevel = runConfigState?.thinkingLevel ?? "off";
	const sendMode = composerState.sendMode;
	const hasContent =
		composerState.value.trim().length > 0 || composerState.images.length > 0;

	return (
		<div
			className="border-t border-border bg-background/95 px-3 pt-2.5 sm:px-4"
			style={{
				paddingBottom:
					"calc(0.75rem + env(safe-area-inset-bottom) + var(--pilo-keyboard-inset, 0px))",
			}}
		>
			<div className="mx-auto w-full max-w-3xl">
				{composerState.status ? (
					<div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-status-warning/35 bg-status-warning/10 px-3 py-1.5 text-xs text-foreground">
						<span className="truncate">{composerState.status}</span>
						<button
							type="button"
							onClick={() => composer.dismissStatus()}
							className="shrink-0 text-muted-foreground hover:text-foreground"
						>
							×
						</button>
					</div>
				) : null}

				<div className="rounded-2xl border border-input bg-card shadow-xs focus-within:ring-2 focus-within:ring-ring/50">
					{/* Attached images */}
					{composerState.images.length > 0 ? (
						<div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
							{composerState.images.map((image) => (
								<span
									key={image.id}
									className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
								>
									<span className="max-w-[140px] truncate">{image.name}</span>
									<button
										type="button"
										onClick={() => composer.removeImage(image.id)}
										className="text-muted-foreground hover:text-foreground"
									>
										×
									</button>
								</span>
							))}
						</div>
					) : null}

					<textarea
						ref={textareaRef}
						rows={1}
						value={composerState.value}
						disabled={disabled}
						onChange={(e) => composer.setValue(e.target.value)}
						onKeyDown={handleKeyDown}
						onPaste={(e) => {
							const files = Array.from(e.clipboardData.files);
							if (files.length > 0) {
								e.preventDefault();
								void composer.addFiles(files);
							}
						}}
						placeholder={
							running
								? sendMode === "steer"
									? "Queue a steering message…"
									: "Queue a follow-up message…"
								: "Message Pi… (Enter to send, Shift+Enter for newline)"
						}
						className="max-h-[180px] min-h-[44px] w-full resize-none bg-transparent px-3.5 py-3 text-base text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50 sm:text-sm"
					/>

					{/* Bottom toolbar */}
					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-2.5 py-2">
						<div className="flex min-w-0 flex-wrap items-center gap-1.5">
							<input
								ref={fileInputRef}
								type="file"
								multiple
								accept="image/*"
								onChange={handleFilePick}
								className="hidden"
							/>
							<button
								type="button"
								disabled={disabled}
								onClick={() => fileInputRef.current?.click()}
								title="Attach image"
								className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40 transition-colors"
							>
								+
							</button>

							{models.length > 0 ? (
								<select
									aria-label="Model"
									value={selectedModelKey}
									onChange={(e) => {
										const picked = models.find(
											(m) => `${m.provider}/${m.id}` === e.target.value,
										);
										if (picked) void runConfig.setModel(picked);
									}}
									className="h-8 max-w-[160px] truncate rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
								>
									{!selectedModel ? (
										<option value="">Default model</option>
									) : null}
									{models.map((m) => {
										const key = `${m.provider}/${m.id}`;
										return (
											<option key={key} value={key}>
												{m.name || m.id}
											</option>
										);
									})}
								</select>
							) : null}

							<select
								aria-label="Thinking level"
								value={thinkingLevel}
								onChange={(e) =>
									void runConfig.setThinkingLevel(
										e.target.value as PiThinkingLevel,
									)
								}
								className="h-8 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
							>
								{THINKING_LEVELS.map((lvl) => (
									<option key={lvl} value={lvl}>
										Think: {lvl}
									</option>
								))}
							</select>

							{running ? (
								<div className="inline-flex rounded-lg border border-border/70 bg-background p-0.5 text-[11px]">
									<button
										type="button"
										onClick={() => composer.setSendMode("steer")}
										className={`rounded-md px-2 py-0.5 transition-colors ${
											sendMode === "steer"
												? "bg-secondary font-medium text-secondary-foreground"
												: "text-muted-foreground hover:text-foreground"
										}`}
									>
										Steer
									</button>
									<button
										type="button"
										onClick={() => composer.setSendMode("follow_up")}
										className={`rounded-md px-2 py-0.5 transition-colors ${
											sendMode === "follow_up"
												? "bg-secondary font-medium text-secondary-foreground"
												: "text-muted-foreground hover:text-foreground"
										}`}
									>
										Follow-up
									</button>
								</div>
							) : null}
						</div>

						<div className="ml-auto flex shrink-0 items-center gap-1.5">
							{running ? (
								<button
									type="button"
									onClick={() => void composer.stop()}
									className="h-8 rounded-lg border border-destructive/40 bg-destructive/10 px-3 text-xs font-medium text-destructive hover:bg-destructive/20 transition-colors"
								>
									Stop
								</button>
							) : null}
							<button
								type="button"
								disabled={disabled || composerState.sending || !hasContent}
								onClick={() => void composer.send()}
								className="h-8 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 transition-opacity"
							>
								{running ? "Queue" : "Send"}
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

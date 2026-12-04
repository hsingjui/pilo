import * as Popover from "@radix-ui/react-popover";
import * as Select from "@radix-ui/react-select";
import {
	AtSign,
	Check,
	ChevronDown,
	FileCode2,
	Loader2,
	Paperclip,
	RotateCcw,
	Send,
	Sparkles,
	Square,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { PiModel, PiThinkingLevel } from "@shared/api/pi-runtime-types";

import { t } from "../../../app/shell/i18n";
import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type { ModelCatalogStore } from "../../../app/state/model-catalog";
import { useSignal } from "../reactive/react";
import type { WebComposerController } from "./web-composer-controller";

export interface WorkspaceComposerProps {
	composer: WebComposerController;
	runConfig: ChatRunConfigStore;
	catalog: ModelCatalogStore;
	disabled: boolean;
}

const DEFAULT_THINKING_LEVELS: readonly PiThinkingLevel[] = [
	"off",
	"low",
	"medium",
	"high",
];

function detectMentionQuery(value: string, cursorPos: number): string | null {
	const before = value.slice(0, cursorPos);
	const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
	return match ? match[1] : null;
}

export function WorkspaceComposer({
	composer,
	runConfig,
	catalog,
	disabled,
}: WorkspaceComposerProps) {
	const state = useSignal(composer.state);
	const target = useSignal(composer.target);
	const runConfigState = useSignal(runConfig.state);
	const catalogState = useSignal(catalog.state);
	const isRunning = useSignal(() => composer.running());

	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const [mentionOpen, setMentionOpen] = useState(false);
	const [mentionQuery, setMentionQuery] = useState("");
	const [mentionResults, setMentionResults] = useState<string[]>([]);
	const [mentionLoading, setMentionLoading] = useState(false);

	const availableModels: readonly PiModel[] = useMemo(
		() => catalogState?.catalog?.models ?? [],
		[catalogState],
	);

	const activeModelKey = runConfigState?.model
		? `${runConfigState.model.provider}/${runConfigState.model.id}`
		: "";
	const activeThinking: PiThinkingLevel =
		runConfigState?.thinkingLevel ?? "medium";
	const thinkingLevels: readonly PiThinkingLevel[] =
		runConfigState?.thinkingLevels && runConfigState.thinkingLevels.length > 0
			? runConfigState.thinkingLevels
			: DEFAULT_THINKING_LEVELS;

	useEffect(() => {
		if (!mentionOpen || !target?.projectId) {
			setMentionResults([]);
			return;
		}
		let cancelled = false;
		setMentionLoading(true);
		const timer = window.setTimeout(() => {
			void composer
				.searchProjectFiles(mentionQuery)
				.then((files) => {
					if (!cancelled) setMentionResults(files.slice(0, 20));
				})
				.finally(() => {
					if (!cancelled) setMentionLoading(false);
				});
		}, 120);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [mentionOpen, mentionQuery, target?.projectId, composer]);

	const handleTextChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
		const nextValue = event.target.value;
		composer.setValue(nextValue);
		const cursor = event.target.selectionStart ?? nextValue.length;
		const inlineQuery = detectMentionQuery(nextValue, cursor);
		if (inlineQuery !== null) {
			setMentionQuery(inlineQuery);
			setMentionOpen(true);
		} else if (mentionOpen) {
			setMentionOpen(false);
		}
	};

	const handlePickMention = (filePath: string) => {
		composer.addMention(filePath);
		const textarea = textareaRef.current;
		if (textarea) {
			const cursor = textarea.selectionStart ?? state.value.length;
			const before = state.value.slice(0, cursor);
			const after = state.value.slice(cursor);
			const stripped = before.replace(/(^|\s)@[^\s@]*$/, "$1");
			if (stripped !== before) {
				composer.setValue(`${stripped}${after}`);
			}
			textarea.focus();
		}
		setMentionOpen(false);
		setMentionQuery("");
	};

	const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Escape" && mentionOpen) {
			event.preventDefault();
			setMentionOpen(false);
			return;
		}
		if (
			event.key === "Enter" &&
			!event.shiftKey &&
			!event.nativeEvent.isComposing
		) {
			event.preventDefault();
			void composer.send();
		}
	};

	const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
		const files = event.clipboardData?.files;
		if (files && files.length > 0) {
			const list = Array.from(files);
			if (list.some((f) => f.type.startsWith("image/"))) {
				event.preventDefault();
				void composer.addFiles(list);
			}
		}
	};

	const handleModelChange = (value: string) => {
		const chosen = availableModels.find(
			(m) => `${m.provider}/${m.id}` === value,
		);
		if (!chosen) return;
		void runConfig.setModel(chosen);
	};

	const handleThinkingChange = (value: string) => {
		void runConfig.setThinkingLevel(value as PiThinkingLevel);
	};

	const canSend =
		!disabled &&
		!state.sending &&
		(state.value.trim().length > 0 ||
			state.images.length > 0 ||
			state.mentions.length > 0);

	return (
		<div
			className="border-t border-border bg-background px-3 pt-2 pb-3 sm:px-6"
			style={{
				paddingBottom:
					"calc(0.75rem + env(safe-area-inset-bottom, 0px) + var(--pilo-keyboard-inset, 0px))",
			}}
		>
			<div className="mx-auto w-full max-w-3xl">
				{state.status ? (
					<div
						role="alert"
						className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
					>
						<span className="min-w-0 break-words">{state.status}</span>
						<div className="flex shrink-0 items-center gap-1">
							{state.canRetry ? (
								<button
									type="button"
									disabled={disabled || state.sending}
									onClick={() => void composer.retrySend()}
									className="inline-flex items-center gap-1 rounded bg-destructive/15 px-2 py-0.5 font-medium text-destructive hover:bg-destructive/25 disabled:opacity-40"
								>
									<RotateCcw className="h-3 w-3" />
									<span>{t("common.retry")}</span>
								</button>
							) : null}
							<button
								type="button"
								onClick={() => composer.dismissStatus()}
								aria-label={t("common.close")}
								className="shrink-0 rounded p-0.5 hover:bg-destructive/15"
							>
								<X className="h-3.5 w-3.5" />
							</button>
						</div>
					</div>
				) : null}

				{state.suggestion ? (
					<div className="mb-2 flex items-center gap-1.5">
						<button
							type="button"
							onClick={() => composer.adoptSuggestion()}
							className="inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/8 px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-primary/15"
						>
							<Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
							<span className="truncate">
								{t("chat.adoptNextPrompt", { text: state.suggestion })}
							</span>
						</button>
						<button
							type="button"
							onClick={() => composer.dismissSuggestion()}
							aria-label={t("common.close")}
							className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<X className="h-3.5 w-3.5" />
						</button>
					</div>
				) : null}

				<div className="rounded-2xl border border-input bg-card p-2.5 shadow-xs focus-within:border-ring">
					{state.mentions.length > 0 || state.images.length > 0 ? (
						<div className="mb-2 flex flex-wrap gap-1.5">
							{state.mentions.map((filePath) => (
								<span
									key={filePath}
									className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-foreground"
								>
									<FileCode2 className="h-3 w-3 shrink-0 text-primary" />
									<span className="truncate font-mono">{filePath}</span>
									<button
										type="button"
										onClick={() => composer.removeMention(filePath)}
										aria-label={t("common.remove")}
										className="rounded p-0.5 text-muted-foreground hover:text-destructive"
									>
										<X className="h-3 w-3" />
									</button>
								</span>
							))}

							{state.images.map((img) => (
								<div
									key={img.id}
									className="relative inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/50 p-1 pr-2 text-[11px]"
								>
									<img
										src={`data:${img.mimeType};base64,${img.data}`}
										alt={img.name}
										className="h-8 w-8 rounded object-cover"
									/>
									<span className="max-w-[110px] truncate text-foreground">
										{img.name}
									</span>
									<button
										type="button"
										onClick={() => composer.removeImage(img.id)}
										aria-label={t("common.remove")}
										className="rounded p-0.5 text-muted-foreground hover:text-destructive"
									>
										<X className="h-3 w-3" />
									</button>
								</div>
							))}
						</div>
					) : null}

					<textarea
						ref={textareaRef}
						rows={2}
						disabled={disabled}
						value={state.value}
						onChange={handleTextChange}
						onKeyDown={handleKeyDown}
						onPaste={handlePaste}
						placeholder={
							disabled ? t("app.selectProject") : t("common.message")
						}
						className="max-h-48 min-h-[44px] w-full resize-none bg-transparent px-1 py-0.5 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
					/>

					<div className="mt-2 flex items-end justify-between gap-2 border-t border-border/60 pt-2">
						<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
							<input
								ref={fileInputRef}
								type="file"
								accept="image/*"
								multiple
								className="hidden"
								onChange={(e) => {
									if (e.target.files) {
										void composer.addFiles(Array.from(e.target.files));
									}
									e.target.value = "";
								}}
							/>

							<button
								type="button"
								disabled={disabled}
								onClick={() => fileInputRef.current?.click()}
								title={t("common.image")}
								className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
							>
								<Paperclip className="h-3.5 w-3.5" />
							</button>

							<Popover.Root open={mentionOpen} onOpenChange={setMentionOpen}>
								<Popover.Trigger asChild>
									<button
										type="button"
										disabled={disabled}
										onMouseDown={(e) => e.preventDefault()}
										title="@"
										className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
									>
										<AtSign className="h-3.5 w-3.5" />
									</button>
								</Popover.Trigger>
								<Popover.Portal>
									<Popover.Content
										side="top"
										align="start"
										sideOffset={8}
										onOpenAutoFocus={(e) => e.preventDefault()}
										className="z-50 w-72 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										<input
											type="text"
											value={mentionQuery}
											onChange={(e) => setMentionQuery(e.target.value)}
											placeholder={t("common.files")}
											className="mb-1.5 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground focus:border-ring focus:outline-none"
										/>
										<div className="max-h-48 overflow-y-auto">
											{mentionLoading ? (
												<div className="flex items-center gap-1.5 px-2 py-2 text-muted-foreground">
													<Loader2 className="h-3.5 w-3.5 animate-spin" />
													<span>{t("common.searching")}</span>
												</div>
											) : mentionResults.length === 0 ? (
												<div className="px-2 py-2 text-muted-foreground">
													{t("common.none")}
												</div>
											) : (
												mentionResults.map((filePath) => (
													<button
														key={filePath}
														type="button"
														onMouseDown={(e) => e.preventDefault()}
														onClick={() => handlePickMention(filePath)}
														className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-[11px] text-foreground hover:bg-hover"
													>
														<FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
														<span className="truncate">{filePath}</span>
													</button>
												))
											)}
										</div>
									</Popover.Content>
								</Popover.Portal>
							</Popover.Root>

							{state.enhancing ? (
								<button
									type="button"
									onClick={() => composer.cancelEnhance()}
									title={t("chat.cancelEnhancePrompt")}
									className="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2 text-[11px] text-primary"
								>
									<Loader2 className="h-3.5 w-3.5 animate-spin" />
									<span className="hidden sm:inline">{t("common.cancel")}</span>
								</button>
							) : (
								<button
									type="button"
									disabled={disabled || !state.value.trim()}
									onClick={() => void composer.enhanceDraft()}
									title={t("chat.enhancePrompt")}
									className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
								>
									<Sparkles className="h-3.5 w-3.5" />
								</button>
							)}

							{state.previousBeforeEnhance ? (
								<button
									type="button"
									onClick={() => composer.undoEnhance()}
									title={t("chat.enhancedDraftNotice")}
									className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
								>
									<RotateCcw className="h-3 w-3" />
								</button>
							) : null}

							{availableModels.length > 0 ? (
								<Select.Root
									value={activeModelKey || undefined}
									onValueChange={handleModelChange}
									disabled={disabled}
								>
									<Select.Trigger
										aria-label={t("settings.selectModel")}
										className="inline-flex h-8 max-w-[155px] items-center justify-between gap-1 rounded-lg border border-border bg-background px-2 text-[11px] text-foreground hover:bg-hover focus:outline-none disabled:opacity-40"
									>
										<Select.Value placeholder={t("settings.selectModel")} />
										<Select.Icon>
											<ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
										</Select.Icon>
									</Select.Trigger>
									<Select.Portal>
										<Select.Content
											position="popper"
											sideOffset={4}
											className="z-50 max-h-64 min-w-[200px] overflow-hidden rounded-xl border border-border bg-card p-1 text-xs shadow-xl"
										>
											<Select.Viewport className="max-h-60 overflow-y-auto">
												{availableModels.map((model) => {
													const val = `${model.provider}/${model.id}`;
													return (
														<Select.Item
															key={val}
															value={val}
															className="relative flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-foreground outline-none hover:bg-hover focus:bg-hover"
														>
															<Select.ItemText>
																{model.name || model.id}
															</Select.ItemText>
															<Select.ItemIndicator>
																<Check className="h-3.5 w-3.5 text-primary" />
															</Select.ItemIndicator>
														</Select.Item>
													);
												})}
											</Select.Viewport>
										</Select.Content>
									</Select.Portal>
								</Select.Root>
							) : null}

							<Select.Root
								value={activeThinking}
								onValueChange={handleThinkingChange}
								disabled={disabled}
							>
								<Select.Trigger
									aria-label={t("chat.thinking")}
									className="inline-flex h-8 items-center justify-between gap-1 rounded-lg border border-border bg-background px-2 text-[11px] text-foreground hover:bg-hover focus:outline-none disabled:opacity-40"
								>
									<Select.Value />
									<Select.Icon>
										<ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
									</Select.Icon>
								</Select.Trigger>
								<Select.Portal>
									<Select.Content
										position="popper"
										sideOffset={4}
										className="z-50 min-w-[116px] overflow-hidden rounded-xl border border-border bg-card p-1 text-xs shadow-xl"
									>
										<Select.Viewport>
											{thinkingLevels.map((level) => (
												<Select.Item
													key={level}
													value={level}
													className="relative flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-foreground outline-none hover:bg-hover focus:bg-hover"
												>
													<Select.ItemText>{level}</Select.ItemText>
													<Select.ItemIndicator>
														<Check className="h-3.5 w-3.5 text-primary" />
													</Select.ItemIndicator>
												</Select.Item>
											))}
										</Select.Viewport>
									</Select.Content>
								</Select.Portal>
							</Select.Root>
						</div>

						<div className="flex items-center gap-1.5">
							{isRunning ? (
								<>
									<div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-[11px]">
										<button
											type="button"
											onClick={() => composer.setSendMode("steer")}
											className={`rounded-md px-2 py-1 font-medium transition-colors ${
												state.sendMode === "steer"
													? "bg-primary text-primary-foreground"
													: "text-muted-foreground hover:text-foreground"
											}`}
										>
											Steer
										</button>
										<button
											type="button"
											onClick={() => composer.setSendMode("follow_up")}
											className={`rounded-md px-2 py-1 font-medium transition-colors ${
												state.sendMode !== "steer"
													? "bg-primary text-primary-foreground"
													: "text-muted-foreground hover:text-foreground"
											}`}
										>
											{t("chat.followUp")}
										</button>
									</div>

									<button
										type="button"
										onClick={() => void composer.stop()}
										className="inline-flex h-8 items-center gap-1 rounded-lg bg-destructive px-2.5 text-xs font-medium text-destructive-foreground hover:opacity-90"
									>
										<Square className="h-3 w-3 fill-current" />
									</button>
								</>
							) : null}

							<button
								type="button"
								disabled={!canSend}
								onClick={() => void composer.send()}
								aria-label={t("common.confirm")}
								className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
							>
								{state.sending ? (
									<Loader2 className="h-3.5 w-3.5 animate-spin" />
								) : (
									<Send className="h-3.5 w-3.5" />
								)}
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

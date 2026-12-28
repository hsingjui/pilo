import type { PiModel, PiThinkingLevel } from "@shared/api/pi-runtime-types";
import {
	readChatMentionDraft,
	writeChatMentionDraft,
	type ChatMention,
} from "@shared/chat/chat-mentions";
import type { SessionMention } from "@shared/chat/session-mentions";
import { Lock, TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type { ModelCatalogStore } from "../../../app/state/model-catalog";
import { useSignal } from "../reactive/react";
import { isTouchViewport } from "../remote/viewport";
import { COMPOSER_SURFACE_BASE_CLASS } from "../workspace/layout-classes";
import { ComposerAttachmentShelf } from "./ComposerAttachmentShelf";
import { ComposerNotices } from "./ComposerNotices";
import { ComposerSuggestionMenu } from "./ComposerSuggestionMenu";
import { ComposerToolbar } from "./ComposerToolbar";
import { useComposerSuggestions } from "./use-composer-suggestions";
import type { WebComposerController } from "./web-composer-controller";

const EMPTY_SESSION_MENTIONS: ReadonlyMap<string, SessionMention> = new Map();
const COMPOSER_TEXTAREA_CLASS =
	"block w-full resize-none border-0 px-1 py-1 font-[family-name:var(--pilo-reading-font-family,var(--pilo-page-font-family))] text-[length:var(--pilo-reading-font-size)] leading-[1.4]";

export interface ComposerSessionOption {
	path: string;
	title: string;
	projectName: string;
}

export interface WorkspaceComposerProps {
	composer: WebComposerController;
	runConfig: ChatRunConfigStore;
	catalog: ModelCatalogStore;
	sessionMentions?: readonly ComposerSessionOption[];
	sessionMentionsMap?: ReadonlyMap<string, SessionMention>;
	disabled: boolean;
	readOnly?: boolean;
	enhanceEnabled?: boolean;
	sendShortcut?: "enter" | "mod-enter";
	predictionUnavailable?: boolean;
	compacting?: boolean;
	pendingCompact?: boolean;
	onCancelPendingCompact?: () => void;
	onCompactContext?: () => Promise<void> | void;
	onOpenFile?: (path: string) => void;
	onPreviewImage?: (src: string, alt: string) => void;
}

export function WorkspaceComposer({
	composer,
	runConfig,
	catalog,
	sessionMentions = [],
	sessionMentionsMap = EMPTY_SESSION_MENTIONS,
	disabled,
	readOnly = false,
	enhanceEnabled = true,
	sendShortcut = "enter",
	predictionUnavailable = false,
	compacting = false,
	pendingCompact = false,
	onCancelPendingCompact,
	onCompactContext,
	onOpenFile,
	onPreviewImage,
}: WorkspaceComposerProps) {
	const state = useSignal(composer.state);
	const target = useSignal(composer.target);
	const runConfigState = useSignal(runConfig.state);
	const catalogState = useSignal(catalog.state);
	const isRunning = useSignal(() => composer.running());
	const isTouch = useSignal(isTouchViewport);

	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const textareaMeasureRef = useRef<HTMLTextAreaElement | null>(null);
	const dragDepthRef = useRef(0);

	const [caret, setCaret] = useState(0);
	const [focused, setFocused] = useState(false);
	const [draggingFiles, setDraggingFiles] = useState(false);

	const headerMissing = Boolean(runConfigState?.headerMissing);
	const locked = headerMissing || readOnly;
	const effectiveDisabled = disabled || locked;

	const availableModels: readonly PiModel[] = useMemo(
		() => catalogState?.catalog?.models ?? [],
		[catalogState],
	);
	const scopeModels: readonly PiModel[] = useMemo(
		() => runConfig.scopeModels,
		[runConfig, runConfigState, catalogState],
	);
	const scopeReady = runConfig.catalogReady;
	const catalogLoading = !catalogState?.loaded || catalogState.refreshing;

	const activeModel = runConfigState?.model ?? null;
	const activeThinking: PiThinkingLevel | null =
		runConfigState?.thinkingLevel ?? null;
	const thinkingLevels: readonly PiThinkingLevel[] =
		runConfigState?.thinkingLevels ?? [];

	const sessionKey = target?.sessionKey ?? null;
	const { text: draftText, references: sessionReferences } = useMemo(
		() => readChatMentionDraft(state.value, sessionMentionsMap, "session"),
		[state.value, sessionMentionsMap],
	);
	const setDraftText = (text: string, sessionToken?: string) => {
		const session = sessionToken
			? sessionMentionsMap.get(sessionToken)
			: undefined;
		const references: readonly ChatMention[] = session
			? [...sessionReferences, { kind: "session", path: session.path, session }]
			: sessionReferences;
		composer.setValue(writeChatMentionDraft(references, text));
	};

	useEffect(() => {
		setCaret(textareaRef.current?.value.length ?? 0);
	}, [sessionKey, composer]);

	// Measure off-flow so typing never temporarily shrinks the composer dock.
	useLayoutEffect(() => {
		const el = textareaRef.current;
		const measure = textareaMeasureRef.current;
		if (!el || !measure) return;
		const maxH = Math.min(
			220,
			Math.max(96, Math.round(window.innerHeight * 0.35)),
		);
		const height = `${Math.min(maxH, Math.max(48, measure.scrollHeight))}px`;
		if (el.style.height !== height) el.style.height = height;
	}, [draftText]);

	const suggestions = useComposerSuggestions({
		composer,
		sessionKey,
		projectId: target?.projectId ?? null,
		value: draftText,
		caret,
		focused,
		disabled: effectiveDisabled,
		catalogCommandsSource: catalogState?.catalog?.commands ?? [],
		sessionMentions,
		textareaRef,
		onChangeValue: setDraftText,
		onCaretChange: setCaret,
		onFocus: () => setFocused(true),
	});

	const hasAttachments =
		state.images.length > 0 ||
		state.mentions.length > 0 ||
		sessionReferences.length > 0;
	const hasDraftText = draftText.trim().length > 0;
	const hasContent = hasDraftText || hasAttachments;
	const ghostSuggestion =
		!effectiveDisabled &&
		!state.sending &&
		!hasContent &&
		!suggestions.menuOpen &&
		state.suggestion
			? state.suggestion
			: null;

	const handleTextChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
		const nextValue = event.target.value;
		setDraftText(nextValue);
		setCaret(event.target.selectionStart ?? nextValue.length);
		setFocused(true);
	};

	const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (suggestions.handleMenuKeyDown(event)) return;

		if (event.key === "Tab" && ghostSuggestion) {
			event.preventDefault();
			composer.adoptSuggestion();
			return;
		}

		if (
			!suggestions.menuOpen &&
			!event.shiftKey &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey &&
			(event.key === "ArrowUp" || event.key === "ArrowDown")
		) {
			const el = textareaRef.current;
			const atStart = !el || (el.selectionStart === 0 && el.selectionEnd === 0);
			const atEnd =
				!el ||
				(el.selectionStart === draftText.length &&
					el.selectionEnd === draftText.length);
			if (
				(event.key === "ArrowUp" && (!draftText || atStart)) ||
				(event.key === "ArrowDown" && (!draftText || atEnd))
			) {
				if (composer.navigateHistory(event.key === "ArrowUp" ? "up" : "down")) {
					event.preventDefault();
					return;
				}
			}
		}

		if (event.key === "Enter") {
			// On touch/mobile devices Return inserts a newline to prevent accidental sends;
			// Cmd/Ctrl+Enter always submits.
			if (isTouch) {
				if (event.metaKey || event.ctrlKey) {
					event.preventDefault();
					void composer.send();
				}
				return;
			}
			if (sendShortcut === "mod-enter") {
				if (event.metaKey || event.ctrlKey) {
					event.preventDefault();
					void composer.send();
				}
				return;
			}
			if (!event.shiftKey) {
				event.preventDefault();
				void composer.send();
			}
		}
	};

	const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
		if (effectiveDisabled) return;
		const files = event.clipboardData?.files;
		if (files && files.length > 0) {
			event.preventDefault();
			void composer.addFiles(Array.from(files));
		}
	};

	const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
		if (effectiveDisabled) return;
		if (!event.dataTransfer?.types?.includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current += 1;
		setDraggingFiles(true);
	};

	const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
		if (effectiveDisabled) return;
		if (!event.dataTransfer?.types?.includes("Files")) return;
		event.preventDefault();
	};

	const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
		if (!event.dataTransfer?.types?.includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
		if (dragDepthRef.current === 0) setDraggingFiles(false);
	};

	const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
		dragDepthRef.current = 0;
		setDraggingFiles(false);
		if (effectiveDisabled) return;
		const files = event.dataTransfer?.files;
		if (files && files.length > 0) {
			event.preventDefault();
			void composer.addFiles(Array.from(files));
		}
	};

	const primaryIsStop = state.sending || (isRunning && !hasContent);
	const primaryDisabled = !primaryIsStop && (effectiveDisabled || !hasContent);
	const showDedicatedStop = isRunning && !state.sending && hasContent;

	return (
		<div
			className="relative w-full"
			onDragEnter={handleDragEnter}
			onDragOver={handleDragOver}
			onDragLeave={handleDragLeave}
			onDrop={handleDrop}
		>
			<ComposerNotices
				hasEnhancedDraft={Boolean(state.previousBeforeEnhance)}
				predictionUnavailable={predictionUnavailable}
				status={state.status}
				onUndoEnhance={() => composer.undoEnhance()}
				onDismissEnhance={() => composer.dismissEnhanceNotice()}
				onDismissStatus={() => composer.dismissStatus()}
			/>

			{suggestions.menuOpen && suggestions.activeQuery ? (
				<ComposerSuggestionMenu
					trigger={suggestions.activeQuery.trigger}
					query={suggestions.activeQuery.query}
					suggestionTitle={suggestions.suggestionTitle}
					mentionTab={suggestions.mentionTab}
					fileLoading={suggestions.fileLoading}
					items={suggestions.suggestionItems}
					selectedIndex={suggestions.selectedSuggestionIndex}
					itemRefs={suggestions.suggestionRefs}
					onChangeMentionTab={suggestions.setMentionTab}
					onSelectIndex={suggestions.setSelectedSuggestionIndex}
					onPick={suggestions.pickSuggestion}
				/>
			) : null}

			{/* Signature Pilo Composer Surface */}
			<div
				className={`${COMPOSER_SURFACE_BASE_CLASS} transition-[border-color,box-shadow,background-color] duration-[var(--dur-2)] ease-[var(--ease)] ${
					locked
						? "overflow-hidden border-status-warning/30 bg-muted"
						: draggingFiles
							? "pilo-composer-surface pilo-composer-layout border-primary ring-2 ring-primary/25"
							: "pilo-composer-surface pilo-composer-layout"
				}`}
			>
				{headerMissing ? (
					<div className="flex items-center gap-2 bg-status-warning/10 px-3 py-2.5 text-xs leading-snug text-status-warning">
						<TriangleAlert className="size-3.5 shrink-0" />
						<span className="min-w-0 flex-1">
							{t("chat.sessionHeaderMissing")}
						</span>
					</div>
				) : readOnly ? (
					<div className="flex items-center gap-2 bg-muted px-3 py-2.5 text-xs leading-snug text-muted-foreground">
						<Lock className="size-3.5 shrink-0" />
						<span className="min-w-0 flex-1">
							{state.value.trim()
								? t("chat.externalReadOnly")
								: t("chat.externalReadOnlyIdle")}
						</span>
					</div>
				) : null}

				<ComposerAttachmentShelf
					images={state.images}
					references={[
						...state.mentions.map((path): ChatMention => ({
							kind: "file",
							path,
						})),
						...sessionReferences,
					]}
					disabled={effectiveDisabled}
					onPreviewImage={onPreviewImage}
					onRemoveImage={(id) => composer.removeImage(id)}
					onOpenFile={onOpenFile}
					onRemoveMention={(mention) => {
						if (mention.kind === "file") {
							composer.removeMention(mention.path);
						} else {
							composer.setValue(
								writeChatMentionDraft(
									sessionReferences.filter(
										(item) => item.path !== mention.path,
									),
									draftText,
								),
							);
							textareaRef.current?.focus();
						}
					}}
				/>

				{!locked || hasDraftText ? (
					<div className="relative">
						<textarea
							ref={textareaRef}
							rows={1}
							disabled={effectiveDisabled}
							data-chat-composer-input=""
							aria-label={t("chat.composerPlaceholder")}
							value={draftText}
							onChange={handleTextChange}
							onSelect={(e) =>
								setCaret(e.currentTarget.selectionStart ?? draftText.length)
							}
							onFocus={() => setFocused(true)}
							onBlur={() => setFocused(false)}
							onKeyDown={handleKeyDown}
							onPaste={handlePaste}
							placeholder={
								ghostSuggestion ??
								(!hasAttachments && !locked
									? t("chat.composerPlaceholder")
									: "")
							}
							className={`${COMPOSER_TEXTAREA_CLASS} input-scrollbar min-h-12 bg-transparent text-input-foreground placeholder:text-input-placeholder focus:outline-none disabled:opacity-50 ${
								ghostSuggestion ? "pr-28" : ""
							}`}
						/>
						<textarea
							ref={textareaMeasureRef}
							data-chat-composer-measure=""
							aria-hidden="true"
							tabIndex={-1}
							readOnly
							value={draftText}
							className={`${COMPOSER_TEXTAREA_CLASS} pointer-events-none invisible absolute inset-x-0 top-0 h-12 overflow-hidden`}
						/>
						{ghostSuggestion ? (
							<button
								type="button"
								data-keep-keyboard=""
								onPointerDown={(e) => e.preventDefault()}
								onClick={() => {
									composer.adoptSuggestion();
									requestAnimationFrame(() => textareaRef.current?.focus());
								}}
								aria-label={t("chat.adoptNextPrompt", {
									text: ghostSuggestion,
								})}
								title={t("chat.acceptNextPrompt")}
								className="absolute top-0 right-0 z-10 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 lg:min-h-7 lg:min-w-0"
							>
								{t("chat.acceptNextPrompt")}
							</button>
						) : null}
					</div>
				) : null}

				<ComposerToolbar
					locked={locked}
					effectiveDisabled={effectiveDisabled}
					sending={state.sending}
					enhancing={state.enhancing}
					enhanceEnabled={
						enhanceEnabled && (state.enhancing || !ghostSuggestion)
					}
					hasDraftText={hasDraftText}
					isRunning={isRunning}
					sendMode={state.sendMode}
					primaryIsStop={primaryIsStop}
					primaryDisabled={primaryDisabled}
					showDedicatedStop={showDedicatedStop}
					onAddFiles={(files) => void composer.addFiles(files)}
					onTriggerInlineMention={suggestions.triggerInlineMention}
					availableModels={availableModels}
					scopeModels={scopeModels}
					scope={catalogState?.scope ?? null}
					scopeReady={scopeReady}
					catalogLoading={catalogLoading}
					savingScope={Boolean(catalogState?.savingScope)}
					catalogError={catalogState?.error ?? null}
					activeModel={activeModel}
					activeThinking={activeThinking}
					thinkingLevels={thinkingLevels}
					configReady={Boolean(runConfigState?.ready)}
					sessionUsage={runConfigState?.session ?? null}
					compacting={compacting}
					pendingCompact={pendingCompact}
					onSelectModel={(model) => void runConfig.setModel(model)}
					onSelectThinking={(level) => void runConfig.setThinkingLevel(level)}
					onRefreshCatalog={() => catalog.refresh()}
					onSaveScope={(models) => catalog.saveScope(models)}
					onCompactContext={onCompactContext}
					onCancelPendingCompact={onCancelPendingCompact}
					onEnhanceDraft={() => void composer.enhanceDraft(sessionMentionsMap)}
					onCancelEnhance={() => composer.cancelEnhance()}
					onChangeSendMode={(mode) => composer.setSendMode(mode)}
					onSend={() => void composer.send()}
					onStop={() => void composer.stop()}
				/>
			</div>
		</div>
	);
}

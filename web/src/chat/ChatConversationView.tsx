import type { HostClient } from "@shared/api/host-client";
import type { Project } from "@shared/api/projects-types";
import type { ChatFileLink } from "@shared/chat/chat-markdown-links";
import { createChatMessageEntranceTracker } from "@shared/chat/chat-message-entrance";
import type { SessionMention } from "@shared/chat/session-mentions";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { AlertCircle, ArrowDown, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { Virtualizer } from "virtua";

import { t } from "../../../app/state/i18n";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { useSignal } from "../reactive/react";
import { AssistantMessageRow } from "./AssistantMessageRow";
import { ChatEmptyHero } from "./ChatEmptyHero";
import { ImageLightbox } from "./ChatImageLightbox";
import { ChatHistorySkeleton } from "./ChatSkeletons";
import {
	CompactionMarkerRow,
	TurnWaitingView,
	WaitingReplyFooterRow,
} from "./ChatStatusRows";
import { ChatTodoCapsule } from "./ChatTodoCapsule";
import { ToolDetailContent } from "./ChatToolActivity";
import { AgentActivityIndicator } from "./CompactActivity";
import { ConversationOutlineRail } from "./ConversationOutlineRail";
import { MarkdownMediaContext } from "./MarkdownText";
import { UserMessageRow } from "./UserMessageRow";
import { ChatDisclosureContext, WebChatExpansion } from "./chat-expansion";
import {
	type ChatWorkPreferences,
	DEFAULT_WORK_PREFERENCES,
} from "./chat-types";
import { useChatConversationScroll } from "./use-chat-conversation-scroll";

export {
	AssistantMessageRow,
	ChatTodoCapsule,
	ToolDetailContent,
	WaitingReplyFooterRow,
	type ChatWorkPreferences,
};

export interface ChatConversationViewProps {
	chat: ChatTranscriptStore;
	client: HostClient;
	isDesktop?: boolean;
	sessionKey: string | null;
	projectId: string | null;
	sessionPath: string | null;
	projectName: string | null;
	sessionTitle: string | null;
	projects?: readonly Project[];
	activeProject?: Project | null;
	workPreferences?: ChatWorkPreferences;
	lastSubmission?: { sessionKey: string } | null;
	onSelectProject?: (projectId: string) => void;
	onFileLink?: (link: ChatFileLink) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
	onCopyFeedback?: (copied: boolean) => void;
	sessionMentions?: ReadonlyMap<string, SessionMention>;
	compacting?: boolean;
	resolveLocalImageUrl?: (imageId: string) => string | undefined;
	canFork?: boolean;
	onForkMessage?: (messageId: string) => void;
	forkingMessageId?: string | null;
	forkDisabled?: boolean;
	scrollContainerRef?: RefObject<HTMLDivElement | null>;
	scrollbarGutterWidth?: number;
}

export function ChatConversationView({
	chat,
	client,
	isDesktop = false,
	sessionKey,
	projectId,
	sessionPath,
	projectName,
	projects,
	activeProject,
	workPreferences = DEFAULT_WORK_PREFERENCES,
	lastSubmission,
	onSelectProject,
	onFileLink,
	onOpenFile,
	onCopyFeedback,
	sessionMentions,
	compacting = false,
	resolveLocalImageUrl,
	canFork = true,
	onForkMessage,
	forkingMessageId,
	forkDisabled,
	scrollContainerRef,
	scrollbarGutterWidth = 0,
}: ChatConversationViewProps) {
	const transcript = useSignal(chat.state);
	const internalScrollRef = useRef<HTMLDivElement | null>(null);
	const activeScrollRef = scrollContainerRef ?? internalScrollRef;
	const [lightbox, setLightbox] = useState<{
		src: string;
		alt: string;
		size?: number;
	} | null>(null);
	const expansionMapRef = useRef<Map<string, WebChatExpansion>>(new Map());
	const entranceTrackerRef = useRef<ReturnType<
		typeof createChatMessageEntranceTracker
	> | null>(null);
	if (entranceTrackerRef.current === null) {
		entranceTrackerRef.current = createChatMessageEntranceTracker();
	}
	const entranceTracker = entranceTrackerRef.current;

	const handleEntranceConsumed = useCallback(
		(messageId: string) => {
			entranceTracker.consumeById(messageId);
		},
		[entranceTracker],
	);

	const expansion = useMemo(() => {
		const key = sessionKey ?? "__draft__";
		let entry = expansionMapRef.current.get(key);
		if (!entry) {
			entry = new WebChatExpansion();
			expansionMapRef.current.set(key, entry);
		}
		return entry;
	}, [sessionKey]);

	const readProjectImage = useCallback(
		(targetProjectId: string, path: string) =>
			client.readProjectImage(targetProjectId, path),
		[client],
	);

	const markdownMedia = useMemo(
		() => ({
			projectId: activeProject?.id ?? projectId,
			projectPath: activeProject?.path ?? null,
			readProjectImage,
			onFileLink,
			onImagePress: (image: { url: string; name: string; size?: number }) =>
				setLightbox({ src: image.url, alt: image.name, size: image.size }),
			onCopyFeedback,
		}),
		[
			activeProject?.id,
			activeProject?.path,
			projectId,
			readProjectImage,
			onFileLink,
			onCopyFeedback,
		],
	);

	const liveMessages = transcript.conversation?.messages;
	const visibleMessages = useMemo(() => {
		const live = liveMessages ?? [];
		const prefix = transcript.historyPrefix.filter(
			(m) => !m.historyPlaceholder,
		);
		return [...prefix, ...live];
	}, [transcript.historyPrefix, liveMessages]);

	entranceTracker.sync({
		sessionKey,
		ready: transcript.status === "ready",
		replayRevision: transcript.replayRevision,
		totalCount: transcript.historyPrefix.length + (liveMessages?.length ?? 0),
		historyPrefixLength: transcript.historyPrefix.length,
		liveMessages: liveMessages ?? [],
		lastSubmission:
			lastSubmission?.sessionKey === sessionKey ? lastSubmission : null,
	});

	const waitingForReply = transcript.waitingForReply === true;
	const waitingClockStartedAtMs = workPreferences.showWorkDuration
		? (transcript.conversation?.active?.workClockStartedAtMs ??
			transcript.waitingClockStartedAtMs)
		: undefined;
	const totalListItems = visibleMessages.length + (waitingForReply ? 1 : 0);

	const hasPlaceholders = useMemo(
		() => transcript.historyPrefix.some((m) => m.historyPlaceholder),
		[transcript.historyPrefix],
	);

	const isLoading = transcript.status === "loading" && totalListItems === 0;
	const isFailed = transcript.status === "failed";
	const isNotLoaded = transcript.status === "not_loaded";
	const hasMessages =
		!isLoading && !isFailed && !isNotLoaded && totalListItems > 0;

	const {
		listRef,
		collapseSpacerRef,
		virtualPadding,
		showScrollToLatest,
		showTopFade,
		loadingEarlier,
		handleLoadEarlier,
		handleScroll,
		handleScrollEnd,
		handleVirtualizerResize,
		handleTouchStart,
		handleTouchMove,
		handleTouchEnd,
		handleWheel,
		scrollToBottom,
		handleDisclosure,
		handleDisclosureSettled,
		handleJumpToOutlineIndex,
	} = useChatConversationScroll({
		chat,
		sessionKey,
		activeScrollRef,
		visibleMessages,
		historyPrefix: transcript.historyPrefix,
		hasPlaceholders,
		hasMessages,
		waitingForReply,
		totalListItems,
		lastSubmission,
	});

	const disclosureContextValue = useMemo(
		() => ({
			expansion,
			onDisclosure: handleDisclosure,
			onDisclosureSettled: handleDisclosureSettled,
		}),
		[expansion, handleDisclosure, handleDisclosureSettled],
	);

	const renderBody = () => {
		if (isLoading) {
			return (
				<div className="flex h-full flex-col">
					<ChatHistorySkeleton
						isDesktop={isDesktop}
						label={t("chat.historyLoading")}
					/>
				</div>
			);
		}
		if (isFailed) {
			return (
				<div className="flex min-h-full flex-col px-3 sm:px-4">
					<div className="mx-auto my-8 w-full max-w-[var(--conversation-max-width)]">
						<div
							role="alert"
							className="flex flex-col gap-3 rounded-xl border border-border/60 bg-muted px-4 py-3.5 text-sm"
						>
							<div className="flex items-start gap-2.5 text-destructive">
								<AlertCircle className="mt-0.5 size-4 shrink-0" />
								<div className="min-w-0 flex-1 space-y-1">
									<div className="font-medium">{t("common.loadFailed")}</div>
									{transcript.message ? (
										<div className="select-text break-words font-mono text-xs text-muted-foreground">
											{transcript.message}
										</div>
									) : null}
								</div>
							</div>
							<div className="flex justify-end">
								<button
									type="button"
									onClick={() => void chat.refresh()}
									className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-hover"
								>
									<RefreshCw className="size-3.5" />
									<span>{t("common.retry")}</span>
								</button>
							</div>
						</div>
					</div>
				</div>
			);
		}
		if (isNotLoaded) {
			return <TurnWaitingView onRefresh={() => void chat.refresh()} />;
		}
		if (totalListItems === 0) {
			return (
				<div className="flex min-h-full flex-col">
					<ChatEmptyHero
						projects={projects}
						activeProject={activeProject}
						projectName={projectName}
						onSelectProject={onSelectProject}
					/>
				</div>
			);
		}

		return (
			<Virtualizer
				ref={listRef}
				scrollRef={activeScrollRef}
				startMargin={virtualPadding.start}
				onScroll={handleScroll}
				onScrollEnd={handleScrollEnd}
				onResize={handleVirtualizerResize}
			>
				{visibleMessages.map((message) => (
					<div key={message.id} className="px-3 sm:px-4">
						<div className="mx-auto w-full max-w-[var(--conversation-max-width)]">
							{message.role === "user" ? (
								<UserMessageRow
									message={message}
									entrance={entranceTracker.peekById(message.id, "user")}
									onEntranceConsumed={handleEntranceConsumed}
									isDesktop={isDesktop}
									client={client}
									projectId={projectId}
									sessionPath={sessionPath}
									sessionKey={sessionKey}
									sessionMentions={sessionMentions}
									onOpenFile={onOpenFile}
									resolveLocalImageUrl={resolveLocalImageUrl}
									onPreviewImage={(src, alt, size) =>
										setLightbox({ src, alt, size })
									}
								/>
							) : message.role === "compaction" ? (
								<CompactionMarkerRow message={message} />
							) : (
								<AssistantMessageRow
									message={message}
									entrance={entranceTracker.peekById(message.id, "assistant")}
									onEntranceConsumed={handleEntranceConsumed}
									isDesktop={isDesktop}
									preferences={workPreferences}
									canFork={canFork}
									onFork={onForkMessage}
									forking={forkingMessageId === message.id}
									forkDisabled={forkDisabled}
									onOpenFile={onOpenFile}
									onPreviewImage={(src, alt) => setLightbox({ src, alt })}
								/>
							)}
						</div>
					</div>
				))}
				{waitingForReply ? (
					<WaitingReplyFooterRow
						key="chat-waiting-reply"
						preferences={workPreferences}
						clockStartedAtMs={waitingClockStartedAtMs}
					/>
				) : null}
				{compacting ? (
					<div key="chat-compacting-footer" className="px-3 py-3 sm:px-4">
						<div className="mx-auto w-full max-w-[var(--conversation-max-width)]">
							<AgentActivityIndicator label={t("chat.compacting")} />
						</div>
					</div>
				) : null}
			</Virtualizer>
		);
	};

	return (
		<ChatDisclosureContext.Provider value={disclosureContextValue}>
			<MarkdownMediaContext.Provider value={markdownMedia}>
				<div className="relative flex min-h-0 flex-1 flex-col">
					{hasMessages && hasPlaceholders ? (
						<div
							className="flex shrink-0 justify-center py-2"
							style={
								scrollbarGutterWidth > 0
									? { paddingRight: scrollbarGutterWidth }
									: undefined
							}
						>
							<button
								type="button"
								disabled={loadingEarlier}
								onClick={handleLoadEarlier}
								className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-3.5 py-1.5 text-xs text-muted-foreground shadow-2xs transition-colors hover:bg-hover hover:text-foreground disabled:opacity-60"
							>
								{loadingEarlier ? (
									<Loader2 className="size-3.5 animate-spin" />
								) : null}
								<span>
									{loadingEarlier
										? t("chat.historyLoading")
										: t("common.previousPage")}
								</span>
							</button>
						</div>
					) : null}

					{isDesktop && hasMessages ? (
						<ConversationOutlineRail
							messages={visibleMessages}
							onJumpToIndex={handleJumpToOutlineIndex}
						/>
					) : null}

					{/* Keep `.chat-scrollbar` (`scrollbar-gutter: stable`) mounted across loading,
				    empty, and message states so the composer and column never jump horizontally. */}
					<div
						ref={activeScrollRef}
						onTouchStart={handleTouchStart}
						onTouchMove={handleTouchMove}
						onTouchEnd={handleTouchEnd}
						onTouchCancel={handleTouchEnd}
						onWheel={handleWheel}
						className="chat-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
						style={
							hasMessages
								? {
										paddingTop: virtualPadding.start,
										paddingBottom: virtualPadding.end,
									}
								: undefined
						}
					>
						{renderBody()}
						{hasMessages ? (
							<div
								ref={collapseSpacerRef}
								data-chat-collapse-spacer=""
								aria-hidden="true"
								className="pointer-events-none shrink-0"
							/>
						) : null}
					</div>

					{/* Top scroll fade mask */}
					{hasMessages ? (
						<div
							aria-hidden="true"
							className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-12 bg-gradient-to-b from-background to-transparent transition-opacity duration-200 ${
								showTopFade ? "opacity-100" : "opacity-0"
							}`}
						/>
					) : null}

					{transcript.abortUnconfirmed ? (
						<div
							className="shrink-0 px-3 py-2 sm:px-4"
							style={
								scrollbarGutterWidth > 0
									? { paddingRight: scrollbarGutterWidth }
									: undefined
							}
						>
							<div className="mx-auto w-full max-w-[var(--conversation-max-width)] text-sm text-destructive">
								{t("chat.modelStreamAbortUnconfirmed")}
							</div>
						</div>
					) : null}

					{hasMessages ? (
						<div
							aria-hidden={!showScrollToLatest || undefined}
							className="pointer-events-none absolute inset-x-0 bottom-6 z-20"
							style={
								scrollbarGutterWidth > 0
									? { paddingRight: scrollbarGutterWidth }
									: undefined
							}
						>
							<div className="px-3 sm:px-4">
								<div className="mx-auto flex w-full max-w-[var(--conversation-max-width)] justify-end">
									<div
										className={`transition-[opacity,translate,scale] duration-[var(--dur-2)] ease-[var(--ease-spring)] ${
											showScrollToLatest
												? "translate-y-0 scale-100 opacity-100"
												: "translate-y-2 scale-95 opacity-0"
										}`}
									>
										<button
											type="button"
											data-testid="chat-scroll-latest"
											tabIndex={showScrollToLatest ? 0 : -1}
											onClick={scrollToBottom}
											aria-label={t("chat.scrollLatest")}
											title={t("chat.scrollLatest")}
											className={`inline-flex size-11 items-center justify-center rounded-full border border-border/70 bg-secondary text-secondary-foreground shadow-md transition-[background-color,scale] duration-[var(--dur-1)] hover:bg-hover active:scale-[0.94] lg:size-8 ${
												showScrollToLatest
													? "pointer-events-auto cursor-pointer"
													: "pointer-events-none"
											}`}
										>
											<ArrowDown className="size-4" />
										</button>
									</div>
								</div>
							</div>
						</div>
					) : null}

					<ImageLightbox
						src={lightbox?.src ?? null}
						alt={lightbox?.alt ?? ""}
						size={lightbox?.size}
						onClose={() => setLightbox(null)}
					/>
				</div>
			</MarkdownMediaContext.Provider>
		</ChatDisclosureContext.Provider>
	);
}

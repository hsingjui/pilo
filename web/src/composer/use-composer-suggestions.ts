import type { PiCommand } from "@shared/api/pi-runtime-types";
import { fileBasename } from "@shared/chat/chat-tool-result";
import {
	activeSuggestionQuery,
	FILE_SUGGESTION_LIMIT,
	piSessionSuggestions,
	TRIGGER_META,
	type ComposerSuggestion,
	type MentionTab,
} from "@shared/chat/composer-suggestions";
import { sessionMentionValue } from "@shared/chat/session-mentions";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import type { ComposerSessionOption } from "./WorkspaceComposer";
import type { WebComposerController } from "./web-composer-controller";

export function useComposerSuggestions({
	composer,
	sessionKey,
	projectId,
	value,
	caret,
	focused,
	disabled,
	catalogCommandsSource,
	sessionMentions,
	textareaRef,
	onCaretChange,
	onFocus,
}: {
	composer: WebComposerController;
	sessionKey: string | null;
	projectId: string | null;
	value: string;
	caret: number;
	focused: boolean;
	disabled: boolean;
	catalogCommandsSource: readonly PiCommand[];
	sessionMentions: readonly ComposerSessionOption[];
	textareaRef: RefObject<HTMLTextAreaElement | null>;
	onCaretChange: (pos: number) => void;
	onFocus: () => void;
}) {
	const suggestionRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const [mentionTab, setMentionTab] = useState<MentionTab>("file");
	const [dismissedQueryKey, setDismissedQueryKey] = useState<string | null>(
		null,
	);
	const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(0);
	const [fileResults, setFileResults] = useState<string[]>([]);
	const [fileLoading, setFileLoading] = useState(false);
	const [liveCommands, setLiveCommands] = useState<readonly PiCommand[]>([]);

	useEffect(() => {
		setDismissedQueryKey(null);
		setSelectedSuggestionIndex(0);
	}, [sessionKey]);

	const activeQuery = useMemo(() => {
		if (disabled) return null;
		const pos = Math.min(caret, value.length);
		return activeSuggestionQuery(value, pos);
	}, [disabled, value, caret]);

	const queryKey = activeQuery
		? `${sessionKey ?? ""}:${activeQuery.start}:${activeQuery.trigger}:${activeQuery.query}`
		: null;
	const menuOpen =
		focused && queryKey !== null && queryKey !== dismissedQueryKey;

	useEffect(() => {
		if (!activeQuery) setDismissedQueryKey(null);
	}, [activeQuery]);

	// Fetch project files when `@` file tab is open.
	useEffect(() => {
		if (
			!menuOpen ||
			activeQuery?.trigger !== "@" ||
			mentionTab !== "file" ||
			!projectId
		) {
			return;
		}
		let cancelled = false;
		setFileLoading(true);
		const timer = window.setTimeout(() => {
			void composer
				.searchProjectFiles(activeQuery.query)
				.then((files) => {
					if (!cancelled) setFileResults(files.slice(0, FILE_SUGGESTION_LIMIT));
				})
				.finally(() => {
					if (!cancelled) setFileLoading(false);
				});
		}, 140);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [
		menuOpen,
		activeQuery?.trigger,
		activeQuery?.query,
		mentionTab,
		projectId,
		composer,
	]);

	// Fetch live Pi extension commands when `/` menu opens on a running session.
	useEffect(() => {
		if (!menuOpen || activeQuery?.trigger !== "/" || !sessionKey) return;
		let cancelled = false;
		void composer.loadLiveCommands().then((cmds) => {
			if (!cancelled) setLiveCommands(cmds);
		});
		return () => {
			cancelled = true;
		};
	}, [menuOpen, activeQuery?.trigger, sessionKey, composer]);

	const catalogCommands = useMemo<readonly ComposerSuggestion[]>(() => {
		const merged = [...catalogCommandsSource, ...liveCommands];
		return merged.map((cmd) => ({
			kind: "command",
			value: cmd.name.startsWith("/") ? cmd.name : `/${cmd.name}`,
			label: cmd.name.startsWith("/") ? cmd.name : `/${cmd.name}`,
			detail: cmd.description ?? undefined,
		}));
	}, [catalogCommandsSource, liveCommands]);

	const suggestionItems = useMemo<readonly ComposerSuggestion[]>(() => {
		if (!activeQuery) return [];
		const needle = activeQuery.query.trim().toLowerCase();
		const matches = (item: ComposerSuggestion) =>
			!needle ||
			[item.label, item.value, item.detail].some((part) =>
				part?.toLowerCase().includes(needle),
			);
		if (activeQuery.trigger === "/") {
			const merged = [...piSessionSuggestions(t), ...catalogCommands];
			const seen = new Set<string>();
			return merged.filter((item) => {
				if (seen.has(item.value)) return false;
				seen.add(item.value);
				return matches(item);
			});
		}
		if (mentionTab === "session") {
			return sessionMentions
				.map((item): ComposerSuggestion => ({
					kind: "session",
					value: sessionMentionValue(item.path),
					label: item.title,
					detail: item.projectName,
				}))
				.filter(matches)
				.slice(0, FILE_SUGGESTION_LIMIT);
		}
		return fileResults
			.map((path): ComposerSuggestion => ({
				kind: "file",
				value: path,
				label: fileBasename(path) || path,
				detail: path,
			}))
			.filter(matches)
			.slice(0, FILE_SUGGESTION_LIMIT);
	}, [activeQuery, catalogCommands, mentionTab, sessionMentions, fileResults]);

	useEffect(() => {
		setSelectedSuggestionIndex(0);
	}, [queryKey, mentionTab, suggestionItems.length]);

	useEffect(() => {
		if (!menuOpen) return;
		suggestionRefs.current[selectedSuggestionIndex]?.scrollIntoView({
			block: "nearest",
		});
	}, [menuOpen, selectedSuggestionIndex]);

	const pickSuggestion = (suggestion: ComposerSuggestion | undefined) => {
		if (!activeQuery || !suggestion) return;
		if (suggestion.kind === "file") {
			composer.addMention(suggestion.value);
			const nextValue = `${value.slice(0, activeQuery.start)}${value.slice(activeQuery.end)}`;
			composer.setValue(nextValue);
			onCaretChange(activeQuery.start);
			requestAnimationFrame(() => {
				const el = textareaRef.current;
				if (el) {
					el.focus();
					el.setSelectionRange(activeQuery.start, activeQuery.start);
				}
			});
		} else {
			const inserted = `${suggestion.value} `;
			const nextValue = `${value.slice(0, activeQuery.start)}${inserted}${value.slice(activeQuery.end)}`;
			const nextPos = activeQuery.start + inserted.length;
			composer.setValue(nextValue);
			onCaretChange(nextPos);
			requestAnimationFrame(() => {
				const el = textareaRef.current;
				if (el) {
					el.focus();
					el.setSelectionRange(nextPos, nextPos);
				}
			});
		}
		setDismissedQueryKey(null);
	};

	const triggerInlineMention = () => {
		const el = textareaRef.current;
		const pos = el?.selectionStart ?? value.length;
		const prefix = pos > 0 && !/\s/.test(value[pos - 1] ?? "") ? " @" : "@";
		const nextValue = `${value.slice(0, pos)}${prefix}${value.slice(pos)}`;
		const nextPos = pos + prefix.length;
		composer.setValue(nextValue);
		setMentionTab("file");
		onCaretChange(nextPos);
		setDismissedQueryKey(null);
		onFocus();
		requestAnimationFrame(() => {
			const node = textareaRef.current;
			if (node) {
				node.focus();
				node.setSelectionRange(nextPos, nextPos);
			}
		});
	};

	const handleMenuKeyDown = (
		event: React.KeyboardEvent<HTMLTextAreaElement>,
	): boolean => {
		if (!menuOpen) return false;
		if (event.key === "Escape") {
			event.preventDefault();
			setDismissedQueryKey(queryKey);
			return true;
		}
		if (event.key === "Tab" && activeQuery?.trigger === "@") {
			event.preventDefault();
			setMentionTab((tab) => (tab === "file" ? "session" : "file"));
			return true;
		}
		if (suggestionItems.length > 0) {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				setSelectedSuggestionIndex((i) => (i + 1) % suggestionItems.length);
				return true;
			}
			if (event.key === "ArrowUp") {
				event.preventDefault();
				setSelectedSuggestionIndex(
					(i) => (i - 1 + suggestionItems.length) % suggestionItems.length,
				);
				return true;
			}
			if (event.key === "Tab" || event.key === "Enter") {
				event.preventDefault();
				pickSuggestion(suggestionItems[selectedSuggestionIndex]);
				return true;
			}
		}
		return false;
	};

	const suggestionTitle =
		activeQuery?.trigger === "@" && mentionTab === "session"
			? t("chat.sessionSuggestion")
			: t(TRIGGER_META[activeQuery?.trigger ?? "@"].titleKey);

	return {
		activeQuery,
		menuOpen,
		mentionTab,
		setMentionTab,
		fileLoading,
		suggestionItems,
		selectedSuggestionIndex,
		setSelectedSuggestionIndex,
		suggestionRefs,
		suggestionTitle,
		pickSuggestion,
		triggerInlineMention,
		handleMenuKeyDown,
	};
}

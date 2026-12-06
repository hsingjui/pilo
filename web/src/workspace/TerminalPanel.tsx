import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { getMonospaceFontFamilyStack } from "@shared/font-settings";
import type { HostPreferenceValues } from "@shared/host-preferences-types";
import { Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { t } from "../../../app/state/i18n";
import type {
	TerminalStore,
	TerminalTab,
} from "../../../app/state/terminal-store";
import { useSignal } from "../reactive/react";
import { resolvedDarkMode } from "../remote/theme";

function fromBase64(data: string): Uint8Array {
	const text = atob(data);
	const bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i += 1) {
		bytes[i] = text.charCodeAt(i);
	}
	return bytes;
}

function terminalTheme(dark: boolean) {
	if (dark) {
		return {
			background: "#121316",
			foreground: "#e8eaed",
			cursor: "#e8eaed",
			cursorAccent: "#121316",
			selectionBackground: "rgba(255, 255, 255, 0.22)",
			black: "#1a1b1e",
			red: "#f87171",
			green: "#4ade80",
			yellow: "#facc15",
			blue: "#60a5fa",
			magenta: "#c084fc",
			cyan: "#22d3ee",
			white: "#e5e7eb",
			brightBlack: "#6b7280",
			brightRed: "#fca5a5",
			brightGreen: "#86efac",
			brightYellow: "#fde047",
			brightBlue: "#93c5fd",
			brightMagenta: "#d8b4fe",
			brightCyan: "#67e8f9",
			brightWhite: "#ffffff",
		};
	}
	return {
		background: "#ffffff",
		foreground: "#1a1b1e",
		cursor: "#1a1b1e",
		cursorAccent: "#ffffff",
		selectionBackground: "rgba(26, 27, 30, 0.16)",
		black: "#1a1b1e",
		red: "#dc2626",
		green: "#16a34a",
		yellow: "#ca8a04",
		blue: "#2563eb",
		magenta: "#9333ea",
		cyan: "#0891b2",
		white: "#e5e7eb",
		brightBlack: "#6b7280",
		brightRed: "#ef4444",
		brightGreen: "#22c55e",
		brightYellow: "#eab308",
		brightBlue: "#3b82f6",
		brightMagenta: "#a855f7",
		brightCyan: "#06b6d4",
		brightWhite: "#111827",
	};
}

const MOBILE_KEYS: readonly { label: string; sequence: string }[] = [
	{ label: "Esc", sequence: "\x1b" },
	{ label: "Tab", sequence: "\t" },
	{ label: "Ctrl+C", sequence: "\x03" },
	{ label: "Ctrl+D", sequence: "\x04" },
	{ label: "↑", sequence: "\x1b[A" },
	{ label: "↓", sequence: "\x1b[B" },
	{ label: "←", sequence: "\x1b[D" },
	{ label: "→", sequence: "\x1b[C" },
];

function TerminalInstance({
	tab,
	store,
	visible,
	preferences,
	isDesktop,
}: {
	tab: TerminalTab;
	store: TerminalStore;
	visible: boolean;
	preferences: HostPreferenceValues | undefined;
	isDesktop: boolean;
}) {
	const dark = useSignal(resolvedDarkMode);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const termRef = useRef<XTerm | null>(null);
	const fitRef = useRef<FitAddon | null>(null);
	const encoderRef = useRef(new TextEncoder());
	const lastSizeRef = useRef<{ cols: number; rows: number } | null>(null);

	useEffect(() => {
		const container = hostRef.current;
		if (!container) return;

		const decoder = new TextDecoder();
		const term = new XTerm({
			cursorBlink: true,
			convertEol: false,
			scrollback: 5000,
			fontFamily: getMonospaceFontFamilyStack(
				preferences?.terminalFontFamily ?? "system-mono",
			),
			fontSize: preferences?.terminalFontSize ?? (isDesktop ? 13 : 12),
			theme: terminalTheme(dark),
		});
		const fitAddon = new FitAddon();
		term.loadAddon(fitAddon);
		term.open(container);
		termRef.current = term;
		fitRef.current = fitAddon;

		const syncSize = () => {
			if (!container.clientWidth || !container.clientHeight) return;
			try {
				fitAddon.fit();
				const cols = term.cols;
				const rows = term.rows;
				if (
					cols > 0 &&
					rows > 0 &&
					(lastSizeRef.current?.cols !== cols ||
						lastSizeRef.current?.rows !== rows)
				) {
					lastSizeRef.current = { cols, rows };
					store.resize(tab.id, cols, rows);
				}
			} catch {
				// Ignore transient fit errors while container is hidden.
			}
		};

		const dataDisposable = term.onData((data) => {
			store.write(tab.id, encoderRef.current.encode(data));
		});

		const flushDecoder = () => {
			const rest = decoder.decode();
			if (rest) term.write(rest);
		};

		const detach = store.attach(tab.id, {
			reset: () => {
				decoder.decode();
				term.reset();
			},
			output: (data) => {
				const text = decoder.decode(fromBase64(data), { stream: true });
				if (text) term.write(text);
			},
			outputTruncated: () => {
				flushDecoder();
				term.write(`\r\n[${t("terminal.outputTruncated")}]\r\n`);
			},
			exit: () => {
				flushDecoder();
				term.write(`\r\n[${t("terminal.processExited")}]\r\n`);
			},
			error: (message) => {
				flushDecoder();
				term.write(`\r\n[${t("terminal.terminalError", { message })}]\r\n`);
			},
		});

		const observer = new ResizeObserver(() => syncSize());
		observer.observe(container);
		requestAnimationFrame(syncSize);

		return () => {
			observer.disconnect();
			detach();
			dataDisposable.dispose();
			term.dispose();
			termRef.current = null;
			fitRef.current = null;
		};
		// Mount terminal once per tab id so scrollback survives theme/font updates.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [tab.id, store]);

	useEffect(() => {
		const term = termRef.current;
		if (!term) return;
		term.options.theme = terminalTheme(dark);
	}, [dark]);

	useEffect(() => {
		const term = termRef.current;
		if (!term) return;
		term.options.fontFamily = getMonospaceFontFamilyStack(
			preferences?.terminalFontFamily ?? "system-mono",
		);
		term.options.fontSize =
			preferences?.terminalFontSize ?? (isDesktop ? 13 : 12);
		requestAnimationFrame(() => {
			try {
				fitRef.current?.fit();
			} catch {
				// Ignore while hidden.
			}
		});
	}, [
		preferences?.terminalFontFamily,
		preferences?.terminalFontSize,
		isDesktop,
	]);

	useEffect(() => {
		if (!visible) return;
		const frame = requestAnimationFrame(() => {
			try {
				fitRef.current?.fit();
				const term = termRef.current;
				if (term && term.cols > 0 && term.rows > 0) {
					store.resize(tab.id, term.cols, term.rows);
					term.focus();
				}
			} catch {
				// Ignore transient fit errors.
			}
		});
		return () => cancelAnimationFrame(frame);
	}, [visible, store, tab.id]);

	return (
		<div
			data-testid={`terminal:${tab.id}`}
			className="absolute inset-0 flex flex-col"
			style={{
				visibility: visible ? "visible" : "hidden",
				pointerEvents: visible ? "auto" : "none",
			}}
		>
			<div
				ref={hostRef}
				className="min-h-0 flex-1 overflow-hidden px-2 py-1.5"
			/>
			{!isDesktop ? (
				<div className="scrollbar-pro flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-border/70 bg-muted/40 px-2 py-1.5">
					{MOBILE_KEYS.map((item) => (
						<button
							key={item.label}
							type="button"
							data-keep-keyboard=""
							onClick={() => {
								store.write(tab.id, encoderRef.current.encode(item.sequence));
								termRef.current?.focus();
							}}
							className="inline-flex min-h-9 shrink-0 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground active:bg-hover"
						>
							{item.label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

export interface TerminalPanelProps {
	terminals: TerminalStore;
	projectId: string | null;
	shownId: string | null;
	preferences: HostPreferenceValues | undefined;
	isDesktop: boolean;
	onOpenError?: (error: unknown) => void;
}

export function TerminalPanel({
	terminals,
	projectId,
	shownId,
	preferences,
	isDesktop,
	onOpenError,
}: TerminalPanelProps) {
	const allTabs = useSignal(terminals.tabs);
	const opening = useSignal(terminals.opening);
	const projectTabs = allTabs.filter((tab) => tab.projectId === projectId);

	return (
		<div
			data-testid="terminal-layer"
			className="flex h-full min-h-0 flex-col bg-background"
		>
			{projectId ? (
				<div className="scrollbar-pro flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/70 px-2 py-1.5">
					{projectTabs.map((tab) => {
						const selected = tab.id === shownId;
						return (
							<div
								key={tab.id}
								className={`inline-flex shrink-0 items-center rounded-md border text-xs transition-colors ${
									selected
										? "border-border bg-muted text-foreground"
										: "border-transparent text-muted-foreground hover:bg-hover hover:text-foreground"
								}`}
							>
								<button
									type="button"
									onClick={() => terminals.select(tab.id)}
									className="flex min-h-8 cursor-pointer items-center gap-1.5 px-2.5"
								>
									<span>
										{tab.title} #{tab.number}
									</span>
									{tab.exited ? (
										<span className="text-2xs text-muted-foreground">
											({t("terminal.exited")})
										</span>
									) : null}
								</button>
								<button
									type="button"
									aria-label={t("common.close")}
									onClick={() => terminals.close(tab.id)}
									className="inline-flex size-7 cursor-pointer items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</button>
							</div>
						);
					})}
					<button
						type="button"
						disabled={opening}
						aria-label={t("terminal.new")}
						title={t("terminal.new")}
						onClick={() => {
							void terminals.open(projectId).catch((error: unknown) => {
								onOpenError?.(error);
							});
						}}
						className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"
					>
						<Plus className="size-4" />
					</button>
				</div>
			) : null}

			<div className="relative min-h-0 flex-1">
				{allTabs.map((tab) => (
					<TerminalInstance
						key={tab.id}
						tab={tab}
						store={terminals}
						visible={tab.id === shownId}
						preferences={preferences}
						isDesktop={isDesktop}
					/>
				))}
			</div>
		</div>
	);
}

import {
	AlertCircle,
	AlertTriangle,
	CheckCircle2,
	Info,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

import { signal } from "@pilo-reactive";
import { useSignal } from "../reactive/react";

export interface WebToastInput {
	variant?: "default" | "success" | "info" | "warning" | "error";
	title: string;
	description?: string;
	countdown?: (secondsLeft: number) => string;
	action?: { label: string; onPress: () => void };
	onDismiss?: () => void;
	timeout?: number;
}

export interface WebToastEntry {
	id: string;
	variant: "default" | "success" | "info" | "warning" | "error";
	title: string;
	description?: string;
	actionLabel?: string;
	closing?: boolean;
}

const DEFAULT_TIMEOUT_MS = 4_000;
const TOAST_EXIT_MS = 150;
const SWIPE_DISMISS_THRESHOLD_PX = 28;
let sequence = 0;

interface ToastTimerMeta {
	timer: ReturnType<typeof setTimeout> | null;
	interval: ReturnType<typeof setInterval> | null;
	remainingMs: number;
	startedAtMs: number;
	paused: boolean;
	countdown?: (secondsLeft: number) => string;
}

/**
 * React toast store compatible with the shared `AppToasts` interface,
 * supporting live countdown descriptions, hover pause, Escape dismiss,
 * and mobile swipe-up dismiss.
 */
export class WebAppToasts {
	readonly items = signal<WebToastEntry[]>([]);
	private readonly timers = new Map<string, ToastTimerMeta>();
	private readonly exitTimers = new Map<
		string,
		ReturnType<typeof setTimeout>
	>();
	private readonly actions = new Map<string, () => void>();
	private readonly dismissCallbacks = new Map<string, () => void>();
	private disposed = false;

	private startCountdownTimer(id: string, meta: ToastTimerMeta): void {
		meta.startedAtMs = Date.now();
		meta.paused = false;
		if (meta.remainingMs <= 0) {
			this.dismiss(id);
			return;
		}
		meta.timer = setTimeout(() => this.dismiss(id), meta.remainingMs);
		if (meta.countdown) {
			const renderCountdown = () => {
				if (meta.paused) return;
				const leftMs = Math.max(
					0,
					meta.remainingMs - (Date.now() - meta.startedAtMs),
				);
				const seconds = Math.max(1, Math.ceil(leftMs / 1000));
				const nextDesc = meta.countdown?.(seconds);
				if (nextDesc !== undefined) {
					this.items.update((list) =>
						list.map((item) =>
							item.id === id ? { ...item, description: nextDesc } : item,
						),
					);
				}
			};
			renderCountdown();
			meta.interval = setInterval(renderCountdown, 500);
		}
	}

	pause(id: string): void {
		const meta = this.timers.get(id);
		if (!meta || meta.paused) return;
		meta.paused = true;
		meta.remainingMs = Math.max(
			0,
			meta.remainingMs - (Date.now() - meta.startedAtMs),
		);
		if (meta.timer) {
			clearTimeout(meta.timer);
			meta.timer = null;
		}
		if (meta.interval) {
			clearInterval(meta.interval);
			meta.interval = null;
		}
	}

	resume(id: string): void {
		const meta = this.timers.get(id);
		if (!meta || !meta.paused || this.disposed) return;
		this.startCountdownTimer(id, meta);
	}

	show(input: WebToastInput): string | null {
		if (this.disposed) return null;
		const id = `toast-${++sequence}`;
		const timeout = input.timeout ?? DEFAULT_TIMEOUT_MS;
		const initialDescription = input.countdown
			? input.countdown(Math.max(1, Math.ceil(timeout / 1000)))
			: input.description;

		const entry: WebToastEntry = {
			id,
			variant: input.variant ?? "default",
			title: input.title,
			description: initialDescription,
			actionLabel: input.action?.label,
		};
		if (input.action) this.actions.set(id, input.action.onPress);
		if (input.onDismiss) this.dismissCallbacks.set(id, input.onDismiss);

		this.items.update((list) => [...list.slice(-2), entry]);

		if (Number.isFinite(timeout) && timeout > 0) {
			const meta: ToastTimerMeta = {
				timer: null,
				interval: null,
				remainingMs: timeout,
				startedAtMs: Date.now(),
				paused: false,
				countdown: input.countdown,
			};
			this.timers.set(id, meta);
			this.startCountdownTimer(id, meta);
		}
		return id;
	}

	dismiss(id: string): void {
		const meta = this.timers.get(id);
		if (meta) {
			if (meta.timer) clearTimeout(meta.timer);
			if (meta.interval) clearInterval(meta.interval);
			this.timers.delete(id);
		}
		if (this.exitTimers.has(id)) return;
		this.actions.delete(id);
		const onDismiss = this.dismissCallbacks.get(id);
		this.dismissCallbacks.delete(id);
		const exists = this.items().some((item) => item.id === id);
		if (exists) {
			this.items.update((list) =>
				list.map((item) =>
					item.id === id ? { ...item, closing: true } : item,
				),
			);
			const exitTimer = setTimeout(() => {
				this.exitTimers.delete(id);
				this.items.update((list) => list.filter((item) => item.id !== id));
			}, TOAST_EXIT_MS);
			this.exitTimers.set(id, exitTimer);
		}
		onDismiss?.();
	}

	performAction(id: string): void {
		const action = this.actions.get(id);
		if (!action) return;
		this.dismissCallbacks.delete(id);
		this.dismiss(id);
		action();
	}

	dispose(): void {
		this.disposed = true;
		for (const meta of this.timers.values()) {
			if (meta.timer) clearTimeout(meta.timer);
			if (meta.interval) clearInterval(meta.interval);
		}
		this.timers.clear();
		for (const timer of this.exitTimers.values()) clearTimeout(timer);
		this.exitTimers.clear();
		this.actions.clear();
		this.dismissCallbacks.clear();
		this.items.set([]);
	}
}

function ToastIcon({ variant }: { variant: WebToastEntry["variant"] }) {
	let icon: ReactNode;
	switch (variant) {
		case "success":
			icon = <CheckCircle2 className="size-4 text-status-success" />;
			break;
		case "warning":
			icon = <AlertTriangle className="size-4 text-status-warning" />;
			break;
		case "error":
			icon = <AlertCircle className="size-4 text-status-danger" />;
			break;
		default:
			icon = <Info className="size-4 text-muted-foreground" />;
			break;
	}
	return (
		<span
			className="flex h-5 shrink-0 items-center justify-center"
			aria-hidden="true"
		>
			{icon}
		</span>
	);
}

function ToastCard({
	item,
	toasts,
}: {
	item: WebToastEntry;
	toasts: WebAppToasts;
}) {
	const touchStartYRef = useRef<number | null>(null);
	const hasDescription = Boolean(item.description);
	const hasAction = Boolean(item.actionLabel);

	return (
		<div
			role="status"
			onMouseEnter={() => toasts.pause(item.id)}
			onMouseLeave={() => toasts.resume(item.id)}
			onTouchStart={(event) => {
				if (event.touches.length === 1) {
					touchStartYRef.current = event.touches[0].clientY;
				}
			}}
			onTouchMove={(event) => {
				if (touchStartYRef.current === null || event.touches.length !== 1) {
					return;
				}
				const dy = event.touches[0].clientY - touchStartYRef.current;
				if (dy <= -SWIPE_DISMISS_THRESHOLD_PX) {
					touchStartYRef.current = null;
					toasts.dismiss(item.id);
				}
			}}
			onTouchEnd={() => {
				touchStartYRef.current = null;
			}}
			className={`${
				item.closing ? "pilo-toast-exit" : "pilo-toast-enter"
			} pointer-events-auto flex w-full max-w-sm ${
				hasDescription ? "items-start" : "items-center"
			} gap-2.5 rounded-xl border border-border/80 bg-popover/95 py-2.5 pr-2 pl-3.5 text-popover-foreground shadow-popover backdrop-blur-xs`}
		>
			<ToastIcon variant={item.variant} />
			<div className="min-w-0 flex-1">
				<div className="text-sm leading-5 font-medium [overflow-wrap:anywhere]">
					{item.title}
				</div>
				{item.description ? (
					<div className="mt-0.5 text-xs leading-4.5 [overflow-wrap:anywhere] text-muted-foreground tabular-nums">
						{item.description}
					</div>
				) : null}
			</div>
			<div
				className={`flex shrink-0 items-center gap-1 ${
					hasDescription && hasAction ? "self-center" : ""
				}`}
			>
				{item.actionLabel ? (
					<button
						type="button"
						onClick={() => toasts.performAction(item.id)}
						className={`${
							hasDescription ? "h-8 sm:h-7" : "-my-1 h-7"
						} inline-flex cursor-pointer items-center justify-center rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-button-hover active:opacity-90`}
					>
						{item.actionLabel}
					</button>
				) : null}
				<button
					type="button"
					onClick={() => toasts.dismiss(item.id)}
					aria-label="Dismiss notification"
					className={`${
						hasDescription && hasAction ? "" : "-my-1.5 sm:-my-1"
					} relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground sm:size-7 sm:after:inset-0`}
				>
					<X className="size-3.5" />
				</button>
			</div>
		</div>
	);
}

export function ToastStack({ toasts }: { toasts: WebAppToasts }) {
	const items = useSignal(toasts.items);

	useEffect(() => {
		if (items.length === 0) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const latest = toasts.items().findLast((entry) => !entry.closing);
			if (latest) toasts.dismiss(latest.id);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [items.length, toasts]);

	if (items.length === 0) return null;

	return (
		<div
			className="pointer-events-none fixed inset-x-0 z-[var(--z-toast)] flex flex-col items-center gap-2 px-3 sm:px-4"
			style={{
				top: "max(0.75rem, calc(env(safe-area-inset-top, 0px) + 0.5rem))",
			}}
			aria-live="polite"
		>
			{items.map((item) => (
				<ToastCard key={item.id} item={item} toasts={toasts} />
			))}
		</div>
	);
}

import { signal } from "@pilo-reactive";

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

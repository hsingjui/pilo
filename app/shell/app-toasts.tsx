import {
	type Accessor,
	cleanup,
	computed,
	context,
	signal,
	type Signal,
	untracked,
} from "nsh";

import type { ToastEntry, ToastManager } from "../ui/toast-stack";

type ToastRuntimeModule = typeof import("./app-toast-runtime");

let toastRuntimeModule: ToastRuntimeModule | null = null;
let toastRuntimePromise: Promise<ToastRuntimeModule | null> | null = null;
const toastRuntimeReady = signal(false);

function loadToastRuntime(): Promise<ToastRuntimeModule | null> {
	if (toastRuntimeModule) return Promise.resolve(toastRuntimeModule);
	toastRuntimePromise ??= import("./app-toast-runtime").then(
		(loaded) => {
			toastRuntimeModule = loaded;
			toastRuntimeReady.set(true);
			return loaded;
		},
		() => {
			toastRuntimePromise = null;
			return null;
		},
	);
	return toastRuntimePromise;
}

export interface AppToast {
	variant?: "default" | "success" | "info" | "warning" | "error";
	title: string;
	description?: string;
	/** Counts down to dismissal without pausing when the stack expands. */
	countdown?: (secondsLeft: number) => string;
	action?: { label: string; onPress: () => void };
	/** Triggered when the toast expires or is dismissed without clicking `action`. */
	onDismiss?: () => void;
	/** Milliseconds it shows; Sonner's 4s without it. */
	timeout?: number;
}

// Sonner's defaults, as React's global `Toaster`.
const DEFAULT_TIMEOUT_MS = 4_000;
const VISIBLE_TOASTS = 3;
let sequence = 0;

type QueuedToastOp =
	| {
			type: "push";
			id: string;
			value: unknown;
			timeout: number | null;
	  }
	| {
			type: "dismiss";
			id: string;
	  };

/**
 * The app's toasts (React's global Sonner): copy results, fork outcomes and
 * settings errors push here; `AppToastStack` shows them.
 *
 * Lazily loads `nsh/base`'s `ToastManager` / `ToastStack` (`nsh_part_toast`
 * side WASM) on first toast so cold startup stays free of toast WASM overhead.
 */
export class AppToasts {
	private manager: ToastManager | null = null;
	private queuedOps: QueuedToastOp[] = [];
	// ToastManager stores JSON, so callbacks must stay on the JS side.
	private readonly actions = new Map<string, () => void>();
	private readonly countdowns = new Map<
		string,
		{
			format: (secondsLeft: number) => string;
			deadline: number | null;
			seconds: Signal<number>;
		}
	>();
	private readonly dismissCallbacks = new Map<string, () => void>();
	private readonly current = signal<ToastEntry[]>([]);
	private readonly expanded = signal(false);
	private timer: ReturnType<typeof setInterval> | null = null;
	private disposed = false;

	show({ action, countdown, onDismiss, ...toast }: AppToast): string | null {
		// A settings request can finish after its dialog closes.
		if (this.disposed) return null;
		const id = `toast-${++sequence}`;
		const timeout = toast.timeout ?? DEFAULT_TIMEOUT_MS;
		if (action) this.actions.set(id, action.onPress);
		if (countdown && Number.isFinite(timeout) && timeout > 0) {
			this.countdowns.set(id, {
				format: countdown,
				deadline: performance.now() + timeout,
				seconds: signal(Math.ceil(timeout / 1_000)),
			});
		}
		if (onDismiss) this.dismissCallbacks.set(id, onDismiss);
		const value = action ? { ...toast, actionLabel: action.label } : toast;
		// Counted toasts use the same clock for their label and dismissal.
		const effectiveTimeout = this.countdowns.has(id) ? null : timeout;
		const manager = this.ensureManager();
		if (manager) {
			manager.push(id, value, { timeout: effectiveTimeout });
			this.tick();
		} else {
			this.queuedOps.push({
				type: "push",
				id,
				value,
				timeout: effectiveTimeout,
			});
			void loadToastRuntime().then(() => this.flushQueuedOps());
		}
		return id;
	}

	dismiss(id: string): void {
		this.actions.delete(id);
		const onDismiss = this.dismissCallbacks.get(id);
		this.dismissCallbacks.delete(id);
		const countdown = this.countdowns.get(id);
		if (countdown) countdown.deadline = null;
		if (this.manager) {
			this.manager.dismiss(id);
			this.tick();
		} else if (this.queuedOps.length > 0) {
			this.queuedOps.push({ type: "dismiss", id });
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

	/** The newest toasts and the ones leaving, oldest first. */
	entries(): ToastEntry[] {
		return this.current();
	}

	descriptionFor(id: string, fallback?: string): string | undefined {
		const countdown = this.countdowns.get(id);
		if (!countdown) return fallback;
		return countdown.format(countdown.seconds());
	}

	setExpanded(expanded: boolean): void {
		this.expanded.set(expanded);
	}

	dispose(): void {
		this.disposed = true;
		if (this.timer !== null) clearInterval(this.timer);
		this.timer = null;
		this.queuedOps = [];
		this.actions.clear();
		this.countdowns.clear();
		this.dismissCallbacks.clear();
		this.manager?.dispose();
		this.manager = null;
	}

	private ensureManager(): ToastManager | null {
		if (this.manager) return this.manager;
		if (!toastRuntimeModule) return null;
		this.manager = new toastRuntimeModule.ToastManager();
		return this.manager;
	}

	private flushQueuedOps(): void {
		if (this.disposed || this.queuedOps.length === 0) return;
		const manager = this.ensureManager();
		if (!manager) return;
		const ops = this.queuedOps;
		this.queuedOps = [];
		for (const op of ops) {
			if (op.type === "push") {
				manager.push(op.id, op.value, { timeout: op.timeout });
			} else {
				manager.dismiss(op.id);
			}
		}
		this.tick();
	}

	private advance(): boolean {
		const manager = this.manager;
		if (!manager) return false;
		const now = performance.now();
		const { changed, ending, removed } = manager.advance(this.expanded());
		let expired = false;
		for (const [id, countdown] of this.countdowns) {
			if (countdown.deadline === null) continue;
			const remainingMs = countdown.deadline - now;
			if (remainingMs <= 0) {
				countdown.deadline = null;
				if (manager.dismiss(id)) {
					ending.push(id);
					expired = true;
				}
			} else {
				const seconds = Math.ceil(remainingMs / 1_000);
				if (seconds !== countdown.seconds()) countdown.seconds.set(seconds);
			}
		}
		for (const id of ending) {
			this.actions.delete(id);
			const onDismiss = this.dismissCallbacks.get(id);
			this.dismissCallbacks.delete(id);
			onDismiss?.();
		}
		for (const entry of removed) {
			this.countdowns.delete(entry.id);
		}
		// An unmounted stack cannot report that the pointer left it.
		if (removed.length > 0 && manager.isEmpty()) this.expanded.set(false);
		return changed || expired;
	}

	// The lifecycle advances on a timer only while a toast is mounted.
	private tick(): void {
		const manager = this.manager;
		if (!manager) return;
		this.advance();
		this.current.set(manager.visible(VISIBLE_TOASTS));
		if (manager.isEmpty()) {
			if (this.timer !== null) clearInterval(this.timer);
			this.timer = null;
		} else if (this.timer === null) {
			this.timer = setInterval(() => {
				const active = this.manager;
				if (!active) {
					if (this.timer !== null) clearInterval(this.timer);
					this.timer = null;
					return;
				}
				if (this.advance()) {
					this.current.set(active.visible(VISIBLE_TOASTS));
				}
				if (active.isEmpty() && this.timer !== null) {
					clearInterval(this.timer);
					this.timer = null;
				}
			}, 16);
		}
	}
}

/** The nearest window or dialog's toasts; without a provider, a warning. */
export const AppToaster = context<AppToasts | null>(null);

/** Shows a toast through the nearest `AppToaster`. */
export function showToast(toasts: AppToasts | null, toast: AppToast): void {
	if (toasts) toasts.show(toast);
	else console.warn("No toaster for", toast.title);
}

export interface AppToastStackProps {
	toasts: AppToasts;
	/** Touch/mobile presentation: safe-area aware, responsive width, visible close button, upward swipe dismiss. */
	touch?: boolean;
	/** Override top safe-area inset (e.g. `MobileViewport().safeAreaTop`). */
	topInset?: Accessor<number> | number;
}

/** The stack at the window's top center, as React's Sonner. */
export function AppToastStack(props: AppToastStackProps) {
	const { toasts } = props;
	const hasToasts = computed(() => toasts.entries().length > 0);
	cleanup(() => toasts.dispose());
	return () => {
		if (!toastRuntimeReady() || !hasToasts()) return null;
		const loaded = toastRuntimeModule;
		if (!loaded) return null;
		const { AppToastOverlay } = loaded;
		return untracked(() => (
			<AppToastOverlay
				toasts={toasts}
				touch={props.touch}
				topInset={props.topInset}
			/>
		));
	};
}

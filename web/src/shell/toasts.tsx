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
}

const DEFAULT_TIMEOUT_MS = 4_000;
let sequence = 0;

/**
 * Lightweight React toast store compatible with the shared `AppToasts`
 * interface used by `ComposerStore`, `ChatExtensionUi`, and session actions.
 */
export class WebAppToasts {
	readonly items = signal<WebToastEntry[]>([]);
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly actions = new Map<string, () => void>();
	private readonly dismissCallbacks = new Map<string, () => void>();
	private disposed = false;

	show(input: WebToastInput): string | null {
		if (this.disposed) return null;
		const id = `toast-${++sequence}`;
		const entry: WebToastEntry = {
			id,
			variant: input.variant ?? "default",
			title: input.title,
			description: input.description,
			actionLabel: input.action?.label,
		};
		if (input.action) this.actions.set(id, input.action.onPress);
		if (input.onDismiss) this.dismissCallbacks.set(id, input.onDismiss);

		this.items.update((list) => [...list.slice(-3), entry]);

		const timeout = input.timeout ?? DEFAULT_TIMEOUT_MS;
		if (Number.isFinite(timeout) && timeout > 0) {
			const timer = setTimeout(() => this.dismiss(id), timeout);
			this.timers.set(id, timer);
		}
		return id;
	}

	dismiss(id: string): void {
		const timer = this.timers.get(id);
		if (timer) {
			clearTimeout(timer);
			this.timers.delete(id);
		}
		this.actions.delete(id);
		const onDismiss = this.dismissCallbacks.get(id);
		this.dismissCallbacks.delete(id);
		this.items.update((list) => list.filter((item) => item.id !== id));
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
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
		this.actions.clear();
		this.dismissCallbacks.clear();
		this.items.set([]);
	}
}

const VARIANT_CLASSES: Record<WebToastEntry["variant"], string> = {
	default: "border-border bg-popover text-popover-foreground",
	success: "border-status-success/40 bg-popover text-popover-foreground",
	info: "border-border bg-popover text-popover-foreground",
	warning: "border-status-warning/40 bg-popover text-popover-foreground",
	error: "border-destructive/40 bg-popover text-popover-foreground",
};

export function ToastStack({ toasts }: { toasts: WebAppToasts }) {
	const items = useSignal(toasts.items);
	if (items.length === 0) return null;

	return (
		<div
			className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4 sm:items-end sm:px-6"
			aria-live="polite"
		>
			{items.map((item) => (
				<div
					key={item.id}
					role="status"
					className={`pointer-events-auto flex w-full max-w-sm items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 shadow-lg ${VARIANT_CLASSES[item.variant]}`}
				>
					<div className="min-w-0 flex-1">
						<div className="text-sm font-medium leading-snug">{item.title}</div>
						{item.description ? (
							<div className="mt-0.5 text-xs text-muted-foreground leading-snug break-words">
								{item.description}
							</div>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						{item.actionLabel ? (
							<button
								type="button"
								onClick={() => toasts.performAction(item.id)}
								className="rounded-md bg-secondary px-2 py-1 text-xs font-medium text-secondary-foreground hover:bg-hover transition-colors"
							>
								{item.actionLabel}
							</button>
						) : null}
						<button
							type="button"
							onClick={() => toasts.dismiss(item.id)}
							aria-label="Dismiss notification"
							className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-hover hover:text-foreground transition-colors"
						>
							×
						</button>
					</div>
				</div>
			))}
		</div>
	);
}

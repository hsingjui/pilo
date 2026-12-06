import {
	AlertCircle,
	AlertTriangle,
	CheckCircle2,
	Info,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

import { useSignal } from "../reactive/react";
import {
	WebAppToasts,
	type WebToastEntry,
	type WebToastInput,
} from "./toast-store";

export { WebAppToasts, type WebToastEntry, type WebToastInput };

const SWIPE_DISMISS_THRESHOLD_PX = 28;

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
			} pointer-events-auto flex w-full max-w-sm items-center gap-2.5 rounded-xl border border-border/80 bg-popover/95 py-2.5 pr-2 pl-3.5 text-popover-foreground shadow-popover backdrop-blur-xs`}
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
			<div className="flex shrink-0 items-center gap-1">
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
						hasDescription ? "" : "-my-1.5 sm:-my-1"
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

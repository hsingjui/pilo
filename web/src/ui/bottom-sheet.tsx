import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { DialogOverlay } from "./dialog";

export interface BottomSheetProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	closeLabel: string;
	dismissDisabled?: boolean;
	preserveFocus?: boolean;
	className?: string;
	children: ReactNode;
}

/**
 * Mobile touch bottom sheet backed by Radix Dialog with safe-area padding,
 * keyboard inset tracking, and swipe-down-to-dismiss on the header grabber.
 */
export function BottomSheet({
	open,
	onOpenChange,
	title,
	closeLabel,
	dismissDisabled = false,
	preserveFocus = false,
	className = "",
	children,
}: BottomSheetProps) {
	const [dragY, setDragY] = useState(0);
	const dragStartYRef = useRef<number | null>(null);
	const dragStartTimeRef = useRef<number>(0);

	useEffect(() => {
		if (!open) {
			setDragY(0);
			dragStartYRef.current = null;
		}
	}, [open]);

	return (
		<RadixDialog.Root
			open={open}
			onOpenChange={onOpenChange}
			modal={!preserveFocus}
		>
			<RadixDialog.Portal>
				{preserveFocus ? (
					<div
						aria-hidden="true"
						data-state={open ? "open" : "closed"}
						onPointerDown={(event) => event.preventDefault()}
						className="pilo-dialog-overlay-motion fixed inset-0 z-[var(--z-dialog-overlay)] bg-black/40"
					/>
				) : (
					<DialogOverlay className="bg-black/40" />
				)}
				<RadixDialog.Content
					aria-describedby={undefined}
					onOpenAutoFocus={(event) => {
						if (preserveFocus) event.preventDefault();
					}}
					style={{
						bottom: 0,
						translate: "0 calc(-1 * var(--pilo-viewport-bottom-offset, 0px))",
						maxHeight:
							"min(82dvh, calc(var(--pilo-viewport-height, 100dvh) - max(0.5rem, env(safe-area-inset-top, 0px))))",
						paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))",
						transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
						transition:
							dragY > 0
								? "none"
								: "transform 200ms var(--ease-spring), translate var(--dur-keyboard, 200ms) var(--ease-keyboard, cubic-bezier(0.22, 1, 0.36, 1))",
					}}
					className={[
						"pilo-sheet-surface pilo-sheet-motion fixed inset-x-0 z-[var(--z-dialog)] mx-auto flex w-full max-w-lg flex-col overflow-hidden border-t border-border/70 outline-none",
						className,
					]
						.filter(Boolean)
						.join(" ")}
				>
					<div
						onTouchStart={(event) => {
							const touch = event.touches[0];
							if (touch) {
								dragStartYRef.current = touch.clientY;
								dragStartTimeRef.current = performance.now();
							}
						}}
						onTouchMove={(event) => {
							const startY = dragStartYRef.current;
							const touch = event.touches[0];
							if (startY === null || !touch || dismissDisabled) return;
							const dy = touch.clientY - startY;
							if (dy > 0) setDragY(dy);
						}}
						onTouchEnd={() => {
							const elapsed = Math.max(
								1,
								performance.now() - dragStartTimeRef.current,
							);
							const velocity = dragY / elapsed;
							if (
								!dismissDisabled &&
								(dragY > 80 || (dragY >= 24 && velocity > 0.35))
							) {
								onOpenChange(false);
							} else {
								setDragY(0);
							}
							dragStartYRef.current = null;
						}}
						className="shrink-0"
					>
						<div className="flex justify-center pt-2 pb-0.5">
							<div className="h-1 w-9 rounded-full bg-muted-foreground/30" />
						</div>
						<div className="flex items-center justify-between pt-0.5 pr-2 pl-4">
							<RadixDialog.Title className="text-sm leading-tight font-medium text-popover-foreground">
								{title}
							</RadixDialog.Title>
							<button
								type="button"
								disabled={dismissDisabled}
								onClick={() => onOpenChange(false)}
								aria-label={closeLabel}
								className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-45"
							>
								<X className="size-4" />
							</button>
						</div>
					</div>
					{children}
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
	);
}

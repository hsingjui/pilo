import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogPortal = RadixDialog.Portal;
export const DialogClose = RadixDialog.Close;
export const DialogTitle = RadixDialog.Title;
export const DialogDescription = RadixDialog.Description;

export interface DialogOverlayProps extends ComponentPropsWithoutRef<
	typeof RadixDialog.Overlay
> {
	className?: string;
}

export function DialogOverlay({
	className = "bg-black/45",
	...props
}: DialogOverlayProps) {
	return (
		<RadixDialog.Overlay
			className={[
				"pilo-dialog-overlay-motion fixed inset-0 z-[var(--z-dialog-overlay)]",
				className,
			]
				.filter(Boolean)
				.join(" ")}
			{...props}
		/>
	);
}

export interface DialogContentProps extends ComponentPropsWithoutRef<
	typeof RadixDialog.Content
> {
	className?: string;
	overlayClassName?: string;
	/** Render only the raw `Dialog.Content` inside the portal without default modal card chrome. */
	unstyled?: boolean;
}

export function DialogContent({
	className = "",
	overlayClassName,
	unstyled = false,
	children,
	...props
}: DialogContentProps) {
	return (
		<RadixDialog.Portal>
			<DialogOverlay className={overlayClassName} />
			<RadixDialog.Content
				className={
					unstyled
						? className
						: [
								"pilo-dialog-content-motion fixed top-1/2 left-1/2 z-[var(--z-dialog)] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-popover p-(--pilo-ui-dialog-padding) text-popover-foreground shadow-popover focus:outline-none",
								className,
							]
								.filter(Boolean)
								.join(" ")
				}
				{...props}
			>
				{children}
			</RadixDialog.Content>
		</RadixDialog.Portal>
	);
}

export interface DialogCloseButtonProps {
	label: string;
	disabled?: boolean;
	className?: string;
}

export function DialogCloseButton({
	label,
	disabled = false,
	className = "",
}: DialogCloseButtonProps) {
	return (
		<RadixDialog.Close asChild>
			<button
				type="button"
				disabled={disabled}
				aria-label={label}
				className={[
					"inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 sm:size-7",
					className,
				]
					.filter(Boolean)
					.join(" ")}
			>
				<X className="size-4" />
			</button>
		</RadixDialog.Close>
	);
}

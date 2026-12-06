import * as RadixPopover from "@radix-ui/react-popover";
import type { ComponentPropsWithoutRef } from "react";

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;

export interface PopoverContentProps extends ComponentPropsWithoutRef<
	typeof RadixPopover.Content
> {
	className?: string;
}

export function PopoverContent({
	sideOffset = 6,
	collisionPadding = 8,
	className = "",
	...props
}: PopoverContentProps) {
	return (
		<RadixPopover.Portal>
			<RadixPopover.Content
				sideOffset={sideOffset}
				collisionPadding={collisionPadding}
				className={[
					"pilo-menu-surface pilo-popover-motion z-[var(--z-popover)]",
					className,
				]
					.filter(Boolean)
					.join(" ")}
				{...props}
			/>
		</RadixPopover.Portal>
	);
}

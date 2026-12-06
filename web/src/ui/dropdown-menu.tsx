import * as RadixDropdownMenu from "@radix-ui/react-dropdown-menu";
import type { ComponentPropsWithoutRef } from "react";

export const DropdownMenu = RadixDropdownMenu.Root;
export const DropdownMenuTrigger = RadixDropdownMenu.Trigger;
export const DropdownMenuGroup = RadixDropdownMenu.Group;

export interface DropdownMenuContentProps extends ComponentPropsWithoutRef<
	typeof RadixDropdownMenu.Content
> {
	className?: string;
}

export function DropdownMenuContent({
	sideOffset = 6,
	collisionPadding = 8,
	className = "",
	...props
}: DropdownMenuContentProps) {
	return (
		<RadixDropdownMenu.Portal>
			<RadixDropdownMenu.Content
				sideOffset={sideOffset}
				collisionPadding={collisionPadding}
				className={[
					"pilo-menu-surface pilo-popover-motion z-[var(--z-popover)] text-sm",
					className,
				]
					.filter(Boolean)
					.join(" ")}
				{...props}
			/>
		</RadixDropdownMenu.Portal>
	);
}

export type DropdownMenuItemVariant = "default" | "destructive";

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<
	typeof RadixDropdownMenu.Item
> {
	variant?: DropdownMenuItemVariant;
	className?: string;
}

export function DropdownMenuItem({
	variant = "default",
	className = "",
	...props
}: DropdownMenuItemProps) {
	const variantClass =
		variant === "destructive"
			? "text-destructive hover:bg-destructive/10 focus:bg-destructive/10"
			: "hover:bg-hover focus:bg-hover";
	return (
		<RadixDropdownMenu.Item
			className={[
				"pilo-menu-item flex cursor-pointer items-center outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
				variantClass,
				className,
			]
				.filter(Boolean)
				.join(" ")}
			{...props}
		/>
	);
}

export function DropdownMenuSeparator({
	className = "",
	...props
}: ComponentPropsWithoutRef<typeof RadixDropdownMenu.Separator>) {
	return (
		<RadixDropdownMenu.Separator
			className={["my-1 h-px bg-border/60", className]
				.filter(Boolean)
				.join(" ")}
			{...props}
		/>
	);
}

export function DropdownMenuLabel({
	className = "",
	...props
}: ComponentPropsWithoutRef<typeof RadixDropdownMenu.Label>) {
	return (
		<RadixDropdownMenu.Label
			className={[
				"px-2.5 py-1 text-[11px] font-medium text-muted-foreground",
				className,
			]
				.filter(Boolean)
				.join(" ")}
			{...props}
		/>
	);
}

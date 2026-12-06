import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant =
	| "default"
	| "secondary"
	| "outline"
	| "ghost"
	| "destructive";

export type ButtonSize = "default" | "sm" | "lg" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
	size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
	default:
		"bg-primary text-primary-foreground shadow-xs hover:bg-button-hover active:bg-button-hover",
	secondary:
		"bg-button-secondary text-button-secondary-foreground shadow-2xs hover:bg-button-secondary-hover active:bg-button-secondary-hover",
	outline:
		"border border-border bg-background text-foreground shadow-2xs hover:bg-hover active:bg-hover",
	ghost: "bg-transparent text-foreground hover:bg-hover active:bg-hover",
	destructive:
		"bg-destructive text-destructive-foreground shadow-xs hover:opacity-90 active:opacity-85",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
	default: "min-h-(--pilo-ui-button-height) px-4 py-2 text-sm",
	sm: "min-h-(--pilo-ui-button-sm-height) px-3 text-xs",
	lg: "min-h-(--pilo-ui-button-lg-height) px-6 text-sm",
	icon: "size-(--pilo-ui-button-icon-size) p-0",
};

export function Button({
	variant = "default",
	size = "default",
	className = "",
	type = "button",
	...props
}: ButtonProps) {
	return (
		<button
			type={type}
			className={[
				"inline-flex shrink-0 cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-md font-medium transition-[background-color,border-color,color,opacity,transform] duration-[var(--dur-1)] ease-[var(--ease)] active:scale-[0.96] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50",
				VARIANT_CLASSES[variant],
				SIZE_CLASSES[size],
				className,
			]
				.filter(Boolean)
				.join(" ")}
			{...props}
		/>
	);
}

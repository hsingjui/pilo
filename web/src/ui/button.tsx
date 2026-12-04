import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "default" | "outline" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
	default:
		"bg-primary text-primary-foreground hover:opacity-90 active:opacity-85",
	outline:
		"border border-border bg-transparent text-foreground hover:bg-hover active:bg-hover",
	ghost: "bg-transparent text-foreground hover:bg-hover active:bg-hover",
};

export function Button({
	variant = "default",
	className = "",
	type = "button",
	...props
}: ButtonProps) {
	return (
		<button
			type={type}
			className={[
				"inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
				VARIANT_CLASSES[variant],
				className,
			]
				.filter(Boolean)
				.join(" ")}
			{...props}
		/>
	);
}

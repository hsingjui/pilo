export interface SpinnerProps {
	className?: string;
	label?: string;
}

export function Spinner({ className = "size-4", label }: SpinnerProps) {
	return (
		<svg
			viewBox="0 0 24 24"
			fill="none"
			aria-label={label}
			aria-hidden={label ? undefined : true}
			className={`animate-spin text-muted-foreground ${className}`}
		>
			<circle
				cx="12"
				cy="12"
				r="9"
				stroke="currentColor"
				strokeOpacity="0.25"
				strokeWidth="2.5"
			/>
			<path
				d="M21 12a9 9 0 0 0-9-9"
				stroke="currentColor"
				strokeWidth="2.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

export interface PiLogoProps {
	className?: string;
	/** Render the official coral/blue/gold geometric brand mark instead of monochrome. */
	colorized?: boolean;
	/** Crop the outer padding of the viewBox to match standard icon optical bounds. */
	trim?: boolean;
}

/** Pi brand mark matching `app/shell/pi-logo.tsx` and `assets/branding/icon.svg`. */
export function PiLogo({
	className = "size-4",
	colorized = false,
	trim = false,
}: PiLogoProps) {
	if (colorized) {
		return (
			<svg
				viewBox={trim ? "112 112 288 288" : "0 0 512 512"}
				aria-hidden="true"
				className={`shrink-0 ${className}`}
			>
				<path fill="#ED6C5D" d="M112 112 H328 V256 H256 V184 H112 Z" />
				<path
					fill="#3183B7"
					d="M112 184 H184 V256 H256 V328 H184 V400 H112 Z"
				/>
				<path fill="#EEB235" d="M328 256 H400 V400 H328 Z" />
			</svg>
		);
	}

	return (
		<svg
			viewBox={trim ? "120 120 560 560" : "0 0 800 800"}
			aria-hidden="true"
			className={`shrink-0 ${className}`}
		>
			<path
				className="fill-current"
				fillRule="evenodd"
				d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z"
			/>
			<path className="fill-current" d="M517.36 400H634.72V634.72H517.36Z" />
		</svg>
	);
}

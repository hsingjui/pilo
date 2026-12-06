import type { HTMLAttributes } from "react";

export interface SkeletonProps extends HTMLAttributes<HTMLElement> {
	/** Uses `--skeleton-line-strong` for higher-emphasis shapes like bubbles, logos, and primary buttons. */
	strong?: boolean;
	/** Render as `<span>` inside phrasing-only parents such as `<button>`. */
	inline?: boolean;
}

const HAS_ROUNDED_CLASS = /\brounded(?:-[\w[\]().-]+)?\b/;

/**
 * Shared themed skeleton block matching `app/ui/skeleton.tsx`:
 * backed by `--skeleton-line(-strong)` with per-block shimmer (disabled under `prefers-reduced-motion`).
 * Decorative only; accessible loading status is announced by the enclosing container.
 */
export function Skeleton({
	className = "",
	strong = false,
	inline = false,
	...props
}: SkeletonProps) {
	const classes = [
		"pilo-skeleton-bone",
		HAS_ROUNDED_CLASS.test(className) ? "" : "rounded-md",
		inline ? "inline-block" : "",
		strong ? "bg-skeleton-line-strong" : "bg-skeleton-line",
		className,
	]
		.filter(Boolean)
		.join(" ");

	if (inline) {
		return <span aria-hidden="true" className={classes} {...props} />;
	}

	return <div aria-hidden="true" className={classes} {...props} />;
}

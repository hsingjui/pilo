import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * Measures the chat scroll viewport's reserved scrollbar gutter (`offsetWidth - clientWidth`)
 * so overlays outside the scroll container (composer dock, scroll-to-latest button) align
 * horizontally with the message column across desktop, overlay scrollbars, and DPI scales.
 */
export function useScrollbarGutterWidth(
	ref: RefObject<HTMLElement | null>,
	enabled = true,
): number {
	const [gutterWidth, setGutterWidth] = useState(0);
	const bindingRef = useRef<{
		viewport: HTMLElement;
		disconnect: () => void;
	} | null>(null);

	useLayoutEffect(
		() => () => {
			bindingRef.current?.disconnect();
			bindingRef.current = null;
		},
		[],
	);

	useLayoutEffect(() => {
		const viewport = enabled ? ref.current : null;
		if (viewport === (bindingRef.current?.viewport ?? null)) return;
		bindingRef.current?.disconnect();
		bindingRef.current = null;
		if (!viewport) {
			setGutterWidth(0);
			return;
		}
		let frame: number | null = null;
		const measure = () => {
			frame = null;
			const nextWidth = Math.max(
				0,
				viewport.offsetWidth - viewport.clientWidth,
			);
			setGutterWidth((currentWidth) =>
				currentWidth === nextWidth ? currentWidth : nextWidth,
			);
		};
		const scheduleMeasure = () => {
			if (frame !== null) return;
			frame = requestAnimationFrame(measure);
		};
		measure();
		const observer = new ResizeObserver(scheduleMeasure);
		observer.observe(viewport);
		bindingRef.current = {
			viewport,
			disconnect: () => {
				observer.disconnect();
				if (frame !== null) cancelAnimationFrame(frame);
			},
		};
	});

	return gutterWidth;
}

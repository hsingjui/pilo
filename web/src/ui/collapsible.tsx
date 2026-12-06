import {
	type ReactNode,
	type Ref,
	type TransitionEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

// Fallback ceiling when `transitionend` cannot fire (e.g. hidden tab, 0px body,
// or non-layout test environments). Normal closes settle on `transitionend`.
const COLLAPSE_UNMOUNT_FALLBACK_MS = 320;

function prefersReducedMotion(): boolean {
	if (
		typeof window === "undefined" ||
		typeof window.matchMedia !== "function"
	) {
		return false;
	}
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface CollapsibleProps {
	open: boolean;
	children: ReactNode;
	className?: string;
	innerClassName?: string;
	/**
	 * When true (default), heavy children mount on first open and unmount after
	 * the close transition settles. Set false to preserve internal DOM state
	 * while collapsed.
	 */
	unmountOnClose?: boolean;
	/**
	 * Optional identity key for recycled rows: switching keys immediately resets
	 * the collapse state instead of animating the previous item's body shut.
	 */
	contentKey?: string;
	/**
	 * Fired once a close transition finishes (after unmount if `unmountOnClose`).
	 * Cancelled if reopened before settling or if reset via `contentKey`.
	 */
	onClosed?: () => void;
	/** Optional ref to the outer collapsible element for height measurement. */
	panelRef?: Ref<HTMLDivElement>;
}

/**
 * Smooth height + opacity collapsible panel using CSS grid-template-rows.
 * Mirrors the desktop nsh Collapsible reveal rhythm while staying zero-dependency
 * and compatible with Virtua virtualized lists and prefers-reduced-motion.
 */
export function Collapsible({
	open,
	children,
	className = "",
	innerClassName = "",
	unmountOnClose = true,
	contentKey,
	onClosed,
	panelRef,
}: CollapsibleProps) {
	const initialMounted = open || !unmountOnClose;
	const [mounted, setMounted] = useState(initialMounted);
	const [visualOpen, setVisualOpen] = useState(open);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const openRef = useRef(open);
	const unmountOnCloseRef = useRef(unmountOnClose);
	const onClosedRef = useRef(onClosed);
	const mountedRef = useRef(initialMounted);
	const wasOpenRef = useRef(open);
	const closingPendingRef = useRef(false);
	const prevKeyRef = useRef(contentKey);
	const closeTimerRef = useRef<number | null>(null);
	const frame1Ref = useRef<number | null>(null);
	const frame2Ref = useRef<number | null>(null);

	openRef.current = open;
	unmountOnCloseRef.current = unmountOnClose;
	onClosedRef.current = onClosed;

	const clearPending = () => {
		if (closeTimerRef.current !== null) {
			window.clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
		if (frame1Ref.current !== null) {
			window.cancelAnimationFrame(frame1Ref.current);
			frame1Ref.current = null;
		}
		if (frame2Ref.current !== null) {
			window.cancelAnimationFrame(frame2Ref.current);
			frame2Ref.current = null;
		}
	};

	const finishClose = () => {
		if (!closingPendingRef.current || openRef.current) return;
		closingPendingRef.current = false;
		clearPending();
		if (unmountOnCloseRef.current && mountedRef.current) {
			mountedRef.current = false;
			setMounted(false);
		}
		onClosedRef.current?.();
	};

	useEffect(() => {
		clearPending();

		const keyChanged = prevKeyRef.current !== contentKey;
		prevKeyRef.current = contentKey;

		if (keyChanged) {
			closingPendingRef.current = false;
			wasOpenRef.current = open;
			const nextMounted = open || !unmountOnClose;
			mountedRef.current = nextMounted;
			setMounted(nextMounted);
			setVisualOpen(open);
			return;
		}

		const reduced = prefersReducedMotion();

		if (open) {
			closingPendingRef.current = false;
			wasOpenRef.current = true;
			if (!mountedRef.current) {
				mountedRef.current = true;
				setMounted(true);
				if (reduced) {
					setVisualOpen(true);
					return;
				}
				setVisualOpen(false);
				frame1Ref.current = window.requestAnimationFrame(() => {
					frame1Ref.current = null;
					frame2Ref.current = window.requestAnimationFrame(() => {
						frame2Ref.current = null;
						setVisualOpen(true);
					});
				});
				return;
			}
			if (reduced) {
				setVisualOpen(true);
			} else {
				frame1Ref.current = window.requestAnimationFrame(() => {
					frame1Ref.current = null;
					setVisualOpen(true);
				});
			}
			return;
		}

		setVisualOpen(false);
		if (!wasOpenRef.current) {
			if (unmountOnClose && mountedRef.current) {
				mountedRef.current = false;
				setMounted(false);
			}
			return;
		}
		wasOpenRef.current = false;
		closingPendingRef.current = true;

		if (reduced || !mountedRef.current) {
			finishClose();
			return;
		}
		closeTimerRef.current = window.setTimeout(() => {
			closeTimerRef.current = null;
			finishClose();
		}, COLLAPSE_UNMOUNT_FALLBACK_MS);
	}, [open, unmountOnClose, contentKey]);

	useEffect(
		() => () => {
			closingPendingRef.current = false;
			clearPending();
		},
		[],
	);

	const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
		if (event.target !== rootRef.current) return;
		if (event.propertyName !== "grid-template-rows") return;
		if (!openRef.current && closingPendingRef.current) {
			finishClose();
		}
	};

	const setRootNode = useCallback(
		(node: HTMLDivElement | null) => {
			rootRef.current = node;
			if (typeof panelRef === "function") {
				panelRef(node);
			} else if (panelRef) {
				panelRef.current = node;
			}
		},
		[panelRef],
	);

	if (!mounted) return null;

	return (
		<div
			ref={setRootNode}
			data-state={visualOpen ? "open" : "closed"}
			aria-hidden={!open || undefined}
			inert={!open ? true : undefined}
			onTransitionEnd={handleTransitionEnd}
			className={`pilo-collapsible ${className}`}
		>
			<div className={`pilo-collapsible-inner ${innerClassName}`}>
				{children}
			</div>
		</div>
	);
}

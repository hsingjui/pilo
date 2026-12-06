import * as RadixDialog from "@radix-ui/react-dialog";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { t } from "../../../app/shell/i18n";
import {
	beginDrawerGesture,
	DRAWER_TRANSITION_MS,
	type DrawerGestureSession,
	estimateMobileDrawerWidth,
	settleDrawerGesture,
	updateDrawerGesture,
} from "./drawer-gesture";

export interface WorkspaceSidebarDrawerHandle {
	startDrag: (progress: number) => void;
	moveDrag: (progress: number) => void;
	finishDrag: (willOpen: boolean) => void;
	getWidth: () => number;
}

export interface SidebarDrawerShellProps {
	isDesktop: boolean;
	open: boolean;
	onClose: () => void;
	drawerDragRef?: RefObject<WorkspaceSidebarDrawerHandle | null>;
	children: (visible: boolean) => ReactNode;
}

export function SidebarDrawerShell({
	isDesktop,
	open,
	onClose,
	drawerDragRef,
	children,
}: SidebarDrawerShellProps) {
	const [mobileMounted, setMobileMounted] = useState(() => !isDesktop && open);
	const [drawerNode, setDrawerNode] = useState<HTMLDivElement | null>(null);
	const [overlayNode, setOverlayNode] = useState<HTMLDivElement | null>(null);
	const [desktopKeepContent, setDesktopKeepContent] = useState(
		() => isDesktop && open,
	);

	const overlayRef = useRef<HTMLDivElement | null>(null);
	const drawerRef = useRef<HTMLDivElement | null>(null);
	const setOverlayElement = useCallback((node: HTMLDivElement | null) => {
		overlayRef.current = node;
		setOverlayNode(node);
	}, []);
	const setDrawerElement = useCallback((node: HTMLDivElement | null) => {
		drawerRef.current = node;
		setDrawerNode(node);
	}, []);
	const dragProgressRef = useRef<number | null>(null);
	const renderedVisualRef = useRef(false);
	const closeTimerRef = useRef<number | null>(null);
	const closeCleanupRef = useRef<(() => void) | null>(null);
	const openRef = useRef(open);
	openRef.current = open;
	const mobileMountedRef = useRef(mobileMounted);
	mobileMountedRef.current = mobileMounted;
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	const sidebarVisible = isDesktop ? open || desktopKeepContent : mobileMounted;

	const clearCloseWait = useCallback(() => {
		if (closeTimerRef.current !== null) {
			window.clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
		if (closeCleanupRef.current) {
			closeCleanupRef.current();
			closeCleanupRef.current = null;
		}
	}, []);

	const applyDrawerProgress = useCallback(
		(progress: number, animated: boolean) => {
			const drawer = drawerRef.current;
			const overlay = overlayRef.current;
			const clamped = Math.max(0, Math.min(1, progress));
			const transform = `translate3d(${(clamped - 1) * 100}%, 0, 0)`;
			const opacity = String(clamped);
			if (drawer) {
				drawer.style.transition = animated ? "" : "none";
				drawer.style.transform = transform;
			}
			if (overlay) {
				overlay.style.transition = animated ? "" : "none";
				overlay.style.opacity = opacity;
			}
		},
		[],
	);

	const scheduleUnmountAfterClose = useCallback(() => {
		clearCloseWait();
		const finish = () => {
			clearCloseWait();
			if (!openRef.current && dragProgressRef.current === null) {
				renderedVisualRef.current = false;
				setMobileMounted(false);
			}
		};
		const drawer = drawerRef.current;
		if (drawer) {
			const onEnd = (event: TransitionEvent) => {
				if (event.target === drawer && event.propertyName === "transform") {
					finish();
				}
			};
			drawer.addEventListener("transitionend", onEnd);
			closeCleanupRef.current = () => {
				drawer.removeEventListener("transitionend", onEnd);
			};
		}
		closeTimerRef.current = window.setTimeout(
			finish,
			DRAWER_TRANSITION_MS + 80,
		);
	}, [clearCloseWait]);

	useImperativeHandle(
		drawerDragRef,
		() => ({
			startDrag: (progress: number) => {
				if (isDesktop) return;
				clearCloseWait();
				dragProgressRef.current = progress;
				if (mobileMountedRef.current && drawerRef.current) {
					applyDrawerProgress(progress, false);
					renderedVisualRef.current = true;
				} else {
					setMobileMounted(true);
				}
			},
			moveDrag: (progress: number) => {
				if (isDesktop) return;
				dragProgressRef.current = progress;
				if (drawerRef.current) {
					applyDrawerProgress(progress, false);
					renderedVisualRef.current = true;
				}
			},
			finishDrag: (willOpen: boolean) => {
				if (isDesktop) return;
				dragProgressRef.current = null;
				const drawer = drawerRef.current;
				if (willOpen) {
					if (drawer) {
						drawer.getBoundingClientRect();
						applyDrawerProgress(1, true);
						renderedVisualRef.current = true;
					}
					return;
				}
				if (mobileMountedRef.current && drawer) {
					drawer.getBoundingClientRect();
					applyDrawerProgress(0, true);
					scheduleUnmountAfterClose();
				} else {
					renderedVisualRef.current = false;
					setMobileMounted(false);
				}
			},
			getWidth: () =>
				drawerRef.current?.offsetWidth ||
				estimateMobileDrawerWidth(window.innerWidth),
		}),
		[applyDrawerProgress, clearCloseWait, isDesktop, scheduleUnmountAfterClose],
	);

	// Keep desktop content alive during collapse animation so lists do not flash empty.
	useEffect(() => {
		if (!isDesktop) {
			setDesktopKeepContent(false);
			return;
		}
		if (open) {
			setDesktopKeepContent(true);
			return;
		}
		const timer = window.setTimeout(
			() => setDesktopKeepContent(false),
			DRAWER_TRANSITION_MS,
		);
		return () => window.clearTimeout(timer);
	}, [isDesktop, open]);

	// Manage mobile drawer mount/unmount and open/close slide transitions.
	useLayoutEffect(() => {
		if (isDesktop) {
			clearCloseWait();
			dragProgressRef.current = null;
			renderedVisualRef.current = false;
			if (mobileMountedRef.current) {
				setMobileMounted(false);
			}
			return;
		}

		if (open && !mobileMounted) {
			setMobileMounted(true);
			return;
		}

		if (!mobileMounted) {
			renderedVisualRef.current = false;
			return;
		}

		// Wait until Radix Portal finishes committing both overlay and drawer DOM nodes.
		if (!drawerNode || !overlayNode) {
			return;
		}

		if (dragProgressRef.current !== null) {
			clearCloseWait();
			applyDrawerProgress(dragProgressRef.current, false);
			renderedVisualRef.current = true;
			return;
		}

		if (open) {
			clearCloseWait();
			if (!renderedVisualRef.current) {
				applyDrawerProgress(0, false);
				drawerNode.getBoundingClientRect();
			}
			applyDrawerProgress(1, true);
			renderedVisualRef.current = true;
			return;
		}

		if (!renderedVisualRef.current) {
			setMobileMounted(false);
			return;
		}

		applyDrawerProgress(0, true);
		scheduleUnmountAfterClose();
	}, [
		applyDrawerProgress,
		clearCloseWait,
		drawerNode,
		isDesktop,
		mobileMounted,
		open,
		overlayNode,
		scheduleUnmountAfterClose,
	]);

	useEffect(() => clearCloseWait, [clearCloseWait]);

	// Native touch listeners on the open mobile drawer allow smooth leftward swipe-to-close
	// with non-passive preventDefault and zero React re-renders during the drag.
	useEffect(() => {
		if (isDesktop || !drawerNode) return;
		const drawer = drawerNode;

		let gesture: DrawerGestureSession | null = null;
		let touchId: number | null = null;

		const findTouch = (list: TouchList): Touch | undefined => {
			if (touchId === null) return list[0];
			for (let i = 0; i < list.length; i += 1) {
				const item = list[i];
				if (item && item.identifier === touchId) return item;
			}
			return undefined;
		};

		const onTouchStart = (event: TouchEvent) => {
			if (!openRef.current || event.touches.length !== 1) return;
			const touch = event.touches[0];
			if (!touch) return;
			touchId = touch.identifier;
			gesture = beginDrawerGesture({
				mode: "close",
				x: touch.clientX,
				y: touch.clientY,
				timeMs: event.timeStamp || performance.now(),
				drawerWidth:
					drawer.offsetWidth || estimateMobileDrawerWidth(window.innerWidth),
			});
		};

		const onTouchMove = (event: TouchEvent) => {
			if (!gesture) return;
			if (event.touches.length !== 1) {
				if (gesture.axis === "horizontal") {
					dragProgressRef.current = null;
					applyDrawerProgress(1, true);
				}
				gesture = null;
				touchId = null;
				return;
			}
			const touch = findTouch(event.touches);
			if (!touch) return;
			const result = updateDrawerGesture(gesture, {
				x: touch.clientX,
				y: touch.clientY,
				timeMs: event.timeStamp || performance.now(),
			});
			gesture = result.session;
			if (!result.lockedHorizontal) return;
			if (event.cancelable) event.preventDefault();
			clearCloseWait();
			dragProgressRef.current = result.progress;
			applyDrawerProgress(result.progress, false);
		};

		const finishCloseDrag = (event: TouchEvent, cancelled: boolean) => {
			const active = gesture;
			const touch = findTouch(event.changedTouches);
			gesture = null;
			touchId = null;
			if (!active) return;
			dragProgressRef.current = null;
			if (active.axis !== "horizontal") return;
			if (!cancelled && event.cancelable) event.preventDefault();
			if (cancelled || !touch) {
				drawer.getBoundingClientRect();
				applyDrawerProgress(1, true);
				return;
			}
			const settled = settleDrawerGesture(active, {
				x: touch.clientX,
				timeMs: event.timeStamp || performance.now(),
			});
			if (!settled.moved) return;
			drawer.getBoundingClientRect();
			if (settled.shouldOpen) {
				applyDrawerProgress(1, true);
			} else {
				onCloseRef.current();
			}
		};

		const onTouchEnd = (event: TouchEvent) => {
			finishCloseDrag(event, false);
		};

		const onTouchCancel = (event: TouchEvent) => {
			finishCloseDrag(event, true);
		};

		drawer.addEventListener("touchstart", onTouchStart, {
			capture: true,
			passive: true,
		});
		document.addEventListener("touchmove", onTouchMove, {
			capture: true,
			passive: false,
		});
		document.addEventListener("touchend", onTouchEnd, {
			capture: true,
			passive: false,
		});
		document.addEventListener("touchcancel", onTouchCancel, {
			capture: true,
			passive: true,
		});
		return () => {
			drawer.removeEventListener("touchstart", onTouchStart, true);
			document.removeEventListener("touchmove", onTouchMove, true);
			document.removeEventListener("touchend", onTouchEnd, true);
			document.removeEventListener("touchcancel", onTouchCancel, true);
		};
	}, [applyDrawerProgress, clearCloseWait, drawerNode, isDesktop]);

	const content = children(sidebarVisible);

	if (isDesktop) {
		return (
			<div
				aria-hidden={!open}
				inert={!open}
				className={`h-full shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-[var(--ease)] ${
					open ? "w-[292px] opacity-100" : "pointer-events-none w-0 opacity-0"
				}`}
			>
				<div
					className={`h-full w-[292px] transition-transform duration-200 ease-[var(--ease)] ${
						open ? "translate-x-0" : "-translate-x-4"
					}`}
				>
					{content}
				</div>
			</div>
		);
	}

	return (
		<RadixDialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			{mobileMounted ? (
				<RadixDialog.Portal forceMount>
					<RadixDialog.Overlay
						ref={setOverlayElement}
						forceMount
						style={{ pointerEvents: open ? "auto" : "none" }}
						className="pilo-drawer-backdrop fixed inset-0 z-[var(--z-dialog-overlay)] bg-black/40"
					/>
					<RadixDialog.Content
						ref={setDrawerElement}
						forceMount
						aria-describedby={undefined}
						onOpenAutoFocus={(event) => {
							event.preventDefault();
							drawerRef.current?.focus({ preventScroll: true });
						}}
						style={{ pointerEvents: open ? "auto" : "none" }}
						className="pilo-mobile-sidebar pilo-drawer-panel fixed inset-y-0 left-0 z-[var(--z-dialog)] flex flex-col overflow-hidden border-r border-sidebar-border/60 bg-sidebar shadow-popover outline-none"
					>
						<RadixDialog.Title className="sr-only">
							{t("common.sessions")}
						</RadixDialog.Title>
						{content}
					</RadixDialog.Content>
				</RadixDialog.Portal>
			) : null}
		</RadixDialog.Root>
	);
}

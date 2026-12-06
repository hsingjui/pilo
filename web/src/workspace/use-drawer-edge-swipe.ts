import { type RefObject, useEffect } from "react";

import type { WorkspaceSidebarDrawerHandle } from "../sidebar/SidebarDrawerShell";
import {
	beginDrawerGesture,
	type DrawerGestureSession,
	estimateMobileDrawerWidth,
	settleDrawerGesture,
	updateDrawerGesture,
} from "../sidebar/drawer-gesture";

function shouldIgnoreDrawerSwipe(target: EventTarget | null): boolean {
	if (typeof window !== "undefined") {
		const selection = window.getSelection()?.toString();
		if (selection && selection.length > 0) return true;
	}
	if (!(target instanceof Element)) return false;
	if (
		target.closest(
			'select, [role="slider"], [role="dialog"], [role="menu"], [role="listbox"]',
		)
	) {
		return true;
	}
	const editable = target.closest('input, textarea, [contenteditable="true"]');
	if (editable && document.activeElement === editable) {
		return true;
	}
	let el: Element | null = target;
	while (el && el !== document.body) {
		const style = window.getComputedStyle(el);
		if (
			(style.overflowX === "auto" || style.overflowX === "scroll") &&
			el.scrollWidth > el.clientWidth + 4 &&
			el.scrollLeft > 1
		) {
			return true;
		}
		el = el.parentElement;
	}
	return false;
}

/**
 * Allows swiping right anywhere in the main mobile workspace (outside scrolled
 * horizontal containers, focused editors, and dialogs) to pull out the drawer.
 */
export function useDrawerEdgeSwipe({
	root,
	enabled,
	drawerDragRef,
	onOpen,
}: {
	root: HTMLDivElement | null;
	enabled: boolean;
	drawerDragRef: RefObject<WorkspaceSidebarDrawerHandle | null>;
	onOpen: () => void;
}) {
	useEffect(() => {
		if (!root || !enabled) return;

		let gesture: DrawerGestureSession | null = null;
		let touchId: number | null = null;
		let startedDrag = false;

		const findTouch = (list: TouchList): Touch | undefined => {
			if (touchId === null) return list[0];
			for (let i = 0; i < list.length; i += 1) {
				const item = list[i];
				if (item && item.identifier === touchId) return item;
			}
			return undefined;
		};

		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 1) {
				if (startedDrag) drawerDragRef.current?.finishDrag(false);
				gesture = null;
				touchId = null;
				startedDrag = false;
				return;
			}
			const touch = event.touches[0];
			if (!touch || shouldIgnoreDrawerSwipe(event.target)) return;
			startedDrag = false;
			touchId = touch.identifier;
			gesture = beginDrawerGesture({
				mode: "open",
				x: touch.clientX,
				y: touch.clientY,
				timeMs: event.timeStamp || performance.now(),
				drawerWidth:
					drawerDragRef.current?.getWidth() ||
					estimateMobileDrawerWidth(window.innerWidth),
			});
		};

		const onTouchMove = (event: TouchEvent) => {
			if (!gesture) return;
			if (event.touches.length !== 1) {
				if (startedDrag) drawerDragRef.current?.finishDrag(false);
				gesture = null;
				touchId = null;
				startedDrag = false;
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
			if (!startedDrag) {
				startedDrag = true;
				drawerDragRef.current?.startDrag(result.progress);
			} else {
				drawerDragRef.current?.moveDrag(result.progress);
			}
		};

		const finishOpenDrag = (event: TouchEvent, cancelled: boolean) => {
			const active = gesture;
			const wasDragging = startedDrag;
			const touch = findTouch(event.changedTouches);
			gesture = null;
			touchId = null;
			startedDrag = false;
			if (!active || !wasDragging) return;
			if (!cancelled && event.cancelable) event.preventDefault();
			if (cancelled || !touch) {
				drawerDragRef.current?.finishDrag(false);
				return;
			}
			const settled = settleDrawerGesture(active, {
				x: touch.clientX,
				timeMs: event.timeStamp || performance.now(),
			});
			drawerDragRef.current?.finishDrag(settled.shouldOpen);
			if (settled.shouldOpen) {
				onOpen();
			}
		};

		const onTouchEnd = (event: TouchEvent) => {
			finishOpenDrag(event, false);
		};

		const onTouchCancel = (event: TouchEvent) => {
			finishOpenDrag(event, true);
		};

		// Listen on capture phase so horizontal swipes are claimed at 4px before the
		// browser initiates edge back-navigation or child elements swallow movement.
		root.addEventListener("touchstart", onTouchStart, {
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
			root.removeEventListener("touchstart", onTouchStart, true);
			document.removeEventListener("touchmove", onTouchMove, true);
			document.removeEventListener("touchend", onTouchEnd, true);
			document.removeEventListener("touchcancel", onTouchCancel, true);
			if (startedDrag) {
				drawerDragRef.current?.finishDrag(false);
			}
		};
	}, [root, enabled, drawerDragRef, onOpen]);
}

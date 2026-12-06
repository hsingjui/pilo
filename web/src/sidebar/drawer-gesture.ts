export type DrawerSwipeMode = "open" | "close";
export type DrawerGestureAxis = "undecided" | "horizontal" | "vertical";

export const DRAWER_GESTURE_ACTIVATION_PX = 4;
export const DRAWER_GESTURE_VERTICAL_SLOP_PX = 12;
export const DRAWER_GESTURE_DIRECTION_RATIO = 1.15;
export const DRAWER_SWIPE_DISTANCE_PX = 64;
export const DRAWER_SWIPE_OPEN_PROGRESS = 0.3;
export const DRAWER_SWIPE_CLOSE_PROGRESS = 0.7;
export const DRAWER_FLICK_MIN_DISTANCE_PX = 24;
export const DRAWER_FLICK_VELOCITY_PX_MS = 0.35;
export const DRAWER_VELOCITY_STALE_MS = 120;
export const DRAWER_TRANSITION_MS = 220;

const DEFAULT_MAX_DRAWER_WIDTH_PX = 320;
const DEFAULT_BACKDROP_RESERVE_PX = 64;
const MIN_DRAWER_WIDTH_PX = 240;

export interface DrawerGestureSession {
	mode: DrawerSwipeMode;
	startX: number;
	startY: number;
	lastX: number;
	lastTimeMs: number;
	velocityX: number;
	drawerWidth: number;
	axis: DrawerGestureAxis;
	progress: number;
}

export interface DrawerGestureUpdateResult {
	session: DrawerGestureSession;
	lockedHorizontal: boolean;
	progress: number;
}

export interface DrawerGestureSettleResult {
	shouldOpen: boolean;
	moved: boolean;
}

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

export function estimateMobileDrawerWidth(viewportWidth: number): number {
	if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
		return DEFAULT_MAX_DRAWER_WIDTH_PX;
	}
	return Math.max(
		MIN_DRAWER_WIDTH_PX,
		Math.min(
			DEFAULT_MAX_DRAWER_WIDTH_PX,
			viewportWidth - DEFAULT_BACKDROP_RESERVE_PX,
		),
	);
}

export function beginDrawerGesture(params: {
	mode: DrawerSwipeMode;
	x: number;
	y: number;
	timeMs: number;
	drawerWidth: number;
}): DrawerGestureSession {
	const drawerWidth = Math.max(1, params.drawerWidth);
	return {
		mode: params.mode,
		startX: params.x,
		startY: params.y,
		lastX: params.x,
		lastTimeMs: params.timeMs,
		velocityX: 0,
		drawerWidth,
		axis: "undecided",
		progress: params.mode === "open" ? 0 : 1,
	};
}

export function updateDrawerGesture(
	session: DrawerGestureSession,
	point: { x: number; y: number; timeMs: number },
): DrawerGestureUpdateResult {
	if (session.axis === "vertical") {
		return {
			session,
			lockedHorizontal: false,
			progress: session.progress,
		};
	}

	const dx = point.x - session.startX;
	const dy = point.y - session.startY;
	const absDy = Math.abs(dy);

	let axis = session.axis;
	if (axis === "undecided") {
		const directionalDx = session.mode === "open" ? dx : -dx;
		if (
			directionalDx <= -DRAWER_GESTURE_VERTICAL_SLOP_PX ||
			(absDy >= DRAWER_GESTURE_VERTICAL_SLOP_PX &&
				directionalDx < absDy * DRAWER_GESTURE_DIRECTION_RATIO)
		) {
			const verticalSession: DrawerGestureSession = {
				...session,
				axis: "vertical",
			};
			return {
				session: verticalSession,
				lockedHorizontal: false,
				progress: session.progress,
			};
		}

		if (
			directionalDx >= DRAWER_GESTURE_ACTIVATION_PX &&
			directionalDx >= absDy * DRAWER_GESTURE_DIRECTION_RATIO
		) {
			axis = "horizontal";
		} else {
			return {
				session,
				lockedHorizontal: false,
				progress: session.progress,
			};
		}
	}

	const dt = point.timeMs - session.lastTimeMs;
	let velocityX = session.velocityX;
	if (dt > 0) {
		const instantVelocity = (point.x - session.lastX) / dt;
		if (
			dt > DRAWER_VELOCITY_STALE_MS ||
			velocityX === 0 ||
			velocityX * instantVelocity < 0
		) {
			velocityX = instantVelocity;
		} else {
			velocityX = velocityX * 0.4 + instantVelocity * 0.6;
		}
	}

	const progress =
		session.mode === "open"
			? clamp01(dx / session.drawerWidth)
			: clamp01(1 + dx / session.drawerWidth);

	const nextSession: DrawerGestureSession = {
		...session,
		axis,
		lastX: point.x,
		lastTimeMs: point.timeMs,
		velocityX,
		progress,
	};

	return {
		session: nextSession,
		lockedHorizontal: true,
		progress,
	};
}

export function settleDrawerGesture(
	session: DrawerGestureSession,
	point: { x: number; timeMs: number },
): DrawerGestureSettleResult {
	if (session.axis !== "horizontal") {
		return {
			shouldOpen: session.mode === "close",
			moved: false,
		};
	}

	const dx = point.x - session.startX;
	const progress =
		session.mode === "open"
			? clamp01(dx / session.drawerWidth)
			: clamp01(1 + dx / session.drawerWidth);
	const stale = point.timeMs - session.lastTimeMs > DRAWER_VELOCITY_STALE_MS;
	const velocityX = stale ? 0 : session.velocityX;

	if (session.mode === "open") {
		if (velocityX <= -DRAWER_FLICK_VELOCITY_PX_MS) {
			return { shouldOpen: false, moved: true };
		}
		const distancePassed =
			dx >= DRAWER_SWIPE_DISTANCE_PX || progress >= DRAWER_SWIPE_OPEN_PROGRESS;
		const flickPassed =
			dx >= DRAWER_FLICK_MIN_DISTANCE_PX &&
			velocityX >= DRAWER_FLICK_VELOCITY_PX_MS;
		return { shouldOpen: distancePassed || flickPassed, moved: true };
	}

	if (velocityX >= DRAWER_FLICK_VELOCITY_PX_MS) {
		return { shouldOpen: true, moved: true };
	}
	const distancePassed =
		-dx >= DRAWER_SWIPE_DISTANCE_PX || progress <= DRAWER_SWIPE_CLOSE_PROGRESS;
	const flickPassed =
		-dx >= DRAWER_FLICK_MIN_DISTANCE_PX &&
		velocityX <= -DRAWER_FLICK_VELOCITY_PX_MS;
	return { shouldOpen: !(distancePassed || flickPassed), moved: true };
}

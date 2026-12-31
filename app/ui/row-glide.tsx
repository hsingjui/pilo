import {
	type Bounds,
	cleanup,
	context,
	createAnimatedValue,
	effect,
	type JSX,
	type MouseEvent,
	reduceMotion,
	signal,
	type StyleProp,
	untracked,
	View,
	type ViewStyle,
	type ViewProps,
} from "nsh";
import { classNames } from "./class-names";
import { MOTION, tactileTransition } from "./motion";

export type RowGlideTone = "default" | "destructive";

export interface RowGlideController {
	show: (bounds: Bounds | null, tone?: RowGlideTone) => void;
	trackViewportRow?: (
		bounds: Bounds | null,
		event: MouseEvent,
		tone?: RowGlideTone,
	) => void;
	leaveViewportRow?: () => void;
	leave: () => void;
	fadeOut: () => void;
	dismiss: () => void;
}

export const RowGlideContext = context<RowGlideController | null>(null);

export interface RowGlideProps {
	class?: string;
	style?: StyleProp<ViewStyle>;
	onLayout?: ViewProps["onLayout"];
	/** Pill surface class for normal rows. */
	pillClass?: string;
	/** Pill surface class for destructive rows (e.g. Delete menu items). */
	destructivePillClass?: string;
	/** Horizontal inset class for the pill in virtualized `viewport` mode. */
	viewportPillInsetClass?: string;
	/** Fade out automatically when the pointer leaves the container (default true). */
	fadeOnMouseLeave?: boolean;
	/** Dismiss the pill when this value changes (e.g. filtered list / tab switch). */
	resetKey?: () => unknown;
	/** Exposes the controller for index-driven lists such as suggestion menus. */
	controller?: (glide: RowGlideController) => void;
	children?: JSX.Element;
	viewport?: (onScroll: () => void) => JSX.Element;
}

/**
 * One highlight pill that glides between sibling rows on the native UI thread
 * without re-rendering the list or moving the active selection.
 */
export function RowGlide(props: RowGlideProps) {
	const top = createAnimatedValue(0);
	const opacity = createAnimatedValue(0);
	const height = signal(0);
	const tone = signal<RowGlideTone>("default");
	const viewport = props.viewport;
	let visible = false;
	let currentY: number | null = null;
	let currentHeight = 0;
	let currentTone: RowGlideTone = "default";
	let viewportTop: number | null = null;
	let viewportRowTop: number | null = null;
	let rowLeaveTimer: ReturnType<typeof setTimeout> | undefined;

	const cancelRowLeave = () => {
		clearTimeout(rowLeaveTimer);
		rowLeaveTimer = undefined;
	};
	const fadeTo = (target: number) => {
		if (reduceMotion()) opacity.set(target);
		else {
			void opacity.timing(target, {
				duration: MOTION.duration.tactile,
				easing: MOTION.easing.standardTuple,
			});
		}
	};
	const showAt = (
		y: number,
		rowHeight: number,
		nextTone: RowGlideTone = "default",
	) => {
		cancelRowLeave();
		if (rowHeight <= 0) return;
		if (nextTone !== currentTone) {
			currentTone = nextTone;
			untracked(() => tone.set(nextTone));
		}
		if (
			visible &&
			currentY !== null &&
			Math.abs(currentY - y) < 0.5 &&
			currentHeight === rowHeight
		) {
			return;
		}
		currentY = y;
		if (rowHeight !== currentHeight) {
			currentHeight = rowHeight;
			untracked(() => height.set(rowHeight));
		}
		if (visible) {
			if (reduceMotion()) top.set(y);
			else void top.spring(y, MOTION.spring.crisp);
			return;
		}
		// Position the first highlight while hidden, even if it was still fading out.
		opacity.set(0);
		top.set(y);
		visible = true;
		fadeTo(1);
	};
	const fadeOut = () => {
		cancelRowLeave();
		viewportRowTop = null;
		currentY = null;
		if (!visible) return;
		visible = false;
		void top.stop();
		fadeTo(0);
	};
	const scheduleFadeOut = () => {
		if (!visible) return;
		cancelRowLeave();
		// Keep the glide alive long enough to cross the gap between rows.
		rowLeaveTimer = setTimeout(fadeOut, MOTION.duration.tactile);
	};
	const glide: RowGlideController = {
		show: (bounds, nextTone) => {
			if (bounds) showAt(bounds.origin.y, bounds.size.height, nextTone);
		},
		trackViewportRow: viewport
			? (bounds, event, nextTone) => {
					if (!bounds || viewportTop === null) return;
					cancelRowLeave();
					// A virtual row's layout origin is relative to its recycled cell.
					const y = event.pagePosition.y - event.position.y - viewportTop;
					const rowHeight = bounds.size.height;
					if (
						viewportRowTop !== null &&
						Math.abs(viewportRowTop - y) < 0.5 &&
						currentHeight === rowHeight &&
						(nextTone ?? "default") === currentTone
					) {
						return;
					}
					viewportRowTop = y;
					showAt(y, rowHeight, nextTone);
				}
			: undefined,
		leaveViewportRow: viewport ? scheduleFadeOut : undefined,
		leave: scheduleFadeOut,
		fadeOut,
		dismiss: () => {
			cancelRowLeave();
			viewportRowTop = null;
			currentY = null;
			visible = false;
			opacity.set(0);
			void top.stop();
		},
	};

	props.controller?.(glide);

	if (props.resetKey) {
		let initialized = false;
		let lastKey: unknown;
		effect(() => {
			const next = props.resetKey!();
			if (!initialized) {
				initialized = true;
				lastKey = next;
				return;
			}
			if (!Object.is(lastKey, next)) {
				lastKey = next;
				untracked(() => glide.dismiss());
			}
		});
	}

	const onViewportScroll = () => {
		viewportRowTop = null;
		if (visible) glide.dismiss();
	};
	cleanup(() => {
		cancelRowLeave();
		void top.stop();
		void opacity.stop();
	});

	const defaultPill =
		props.pillClass ?? "rounded-(--pilo-menu-item-radius) bg-hover";
	const destructivePill =
		props.destructivePillClass ??
		"rounded-(--pilo-menu-item-radius) bg-destructive/10";
	const pillInset = viewport
		? (props.viewportPillInsetClass ?? "inset-x-0")
		: "inset-x-0";

	const updateViewportTop = viewport
		? ({ pagePosition, position }: MouseEvent) => {
				viewportTop = pagePosition.y - position.y;
			}
		: undefined;

	return (
		<View
			class={classNames(
				viewport
					? "relative min-h-0 w-full min-w-0 flex-1 overflow-hidden"
					: "relative",
				props.class,
			)}
			style={props.style}
			onLayout={props.onLayout}
			onMouseEnter={updateViewportTop}
			onMouseMove={updateViewportTop}
			onMouseLeave={() => {
				viewportTop = null;
				if (props.fadeOnMouseLeave !== false) fadeOut();
			}}
		>
			<View
				class={classNames(
					"pointer-events-none absolute top-0",
					pillInset,
					tone() === "destructive" ? destructivePill : defaultPill,
				)}
				style={[
					tactileTransition("background-color"),
					{
						height: height(),
						opacity,
						transform: [{ translateY: top }],
					},
				]}
			/>
			<RowGlideContext.Provider value={glide}>
				{viewport ? viewport(onViewportScroll) : props.children}
			</RowGlideContext.Provider>
		</View>
	);
}

/** Binds a row's layout and pointer events to the nearest `RowGlide`. */
export function createRowGlideProps(
	glide: RowGlideController | null,
	options?: {
		enabled?: () => boolean;
		tone?: () => RowGlideTone;
	},
) {
	let bounds: Bounds | null = null;
	const trackViewportRow = glide?.trackViewportRow;
	const show = (event?: MouseEvent) => {
		if (!glide || options?.enabled?.() === false) return;
		const tone = options?.tone?.();
		if (trackViewportRow) {
			if (event) trackViewportRow(bounds, event, tone);
		} else {
			glide.show(bounds, tone);
		}
	};
	return {
		onLayout: (event: { bounds: Bounds }) => {
			bounds = event.bounds;
		},
		onMouseEnter: glide ? (event: MouseEvent) => show(event) : undefined,
		onMouseMove: trackViewportRow
			? (event: MouseEvent) => show(event)
			: undefined,
		onMouseLeave: glide?.leaveViewportRow,
	};
}

import {
	type Accessor,
	batch,
	type Bounds,
	cleanup,
	createAnimatedValue,
	effect,
	type GestureResponderEvent,
	type Point,
	type ScrollRef,
	signal,
	untracked,
	type ViewRef,
} from "nsh";

type Frame = NonNullable<Awaited<ReturnType<ViewRef["measure"]>>>;

export type SidebarProjectViewport = {
	scroll: Accessor<ScrollRef | null>;
	content: Accessor<ViewRef | null>;
	offset: Accessor<number>;
};

type DragGeometry = {
	group: Frame;
	clip: Frame;
	rows: Bounds[];
	grabOffset: number;
	groupTopAtZero: number;
	scrollOffset: number;
	maxScroll: number;
};

type Drag = {
	id: string;
	order: readonly string[];
	from: number;
	point: Point;
	released: boolean;
	geometry?: DragGeometry;
};

function contains(frame: Frame, point: Point) {
	const { size } = frame.bounds;
	const origin = frame.pagePosition;
	return (
		point.x >= origin.x &&
		point.x < origin.x + size.width &&
		point.y >= origin.y &&
		point.y < origin.y + size.height
	);
}

function sameBounds(a: Bounds, b: Bounds) {
	return (
		a.origin.x === b.origin.x &&
		a.origin.y === b.origin.y &&
		a.size.width === b.size.width &&
		a.size.height === b.size.height
	);
}

function sameFrame(a: Frame, b: Frame) {
	return (
		a.pagePosition.x === b.pagePosition.x &&
		a.pagePosition.y === b.pagePosition.y &&
		sameBounds(a.bounds, b.bounds)
	);
}

/** Sorts whole project sections, including their expanded sessions. */
export function createSidebarProjectSort(
	ids: Accessor<readonly string[]>,
	enabled: Accessor<boolean>,
	viewport: SidebarProjectViewport,
	onOrder: (ids: readonly string[]) => void,
) {
	const rows = new Map<string, Bounds>();
	const draggedId = signal<string | null>(null);
	const displacement = signal<{
		order: readonly string[];
		from: number;
		to: number;
		distance: number;
	} | null>(null);
	const preview = signal<{ id: string; height: number } | null>(null);
	const previewY = createAnimatedValue(0);
	let group: ViewRef | null = null;
	let drag: Drag | null = null;
	let scrollFrame: number | undefined;

	const stopEdgeScroll = () => {
		cancelAnimationFrame(scrollFrame);
		scrollFrame = undefined;
	};
	const cancel = () => {
		stopEdgeScroll();
		drag = null;
		batch(() => {
			preview.set(null);
			draggedId.set(null);
			displacement.set(null);
		});
	};
	cleanup(cancel);

	function target(
		from: number,
		point: Point,
		rows: Bounds[],
		groupFrame: Frame,
		clip: Frame,
	) {
		if (!contains(groupFrame, point) || !contains(clip, point)) return from;
		const y = point.y - groupFrame.pagePosition.y;
		const slot = rows.findIndex(
			(row) => y < row.origin.y + row.size.height / 2,
		);
		const index = slot < 0 ? rows.length : slot;
		return index > from ? index - 1 : index;
	}

	function edgeScrollTarget(current: Drag) {
		const geometry = current.geometry;
		const { point } = current;
		if (
			!geometry ||
			!contains(geometry.clip, point) ||
			!contains(geometry.group, point)
		) {
			return null;
		}
		const { clip, group, maxScroll, scrollOffset } = geometry;
		const height = clip.bounds.size.height;
		const edge = Math.min(28, height / 2);
		const y = point.y - clip.pagePosition.y;
		const groupY = point.y - group.pagePosition.y;
		// Stop at the connection's edges so a valid drop remains under the pointer.
		const step =
			y < edge
				? -Math.min(12, groupY)
				: height - y < edge
					? Math.min(12, Math.max(0, group.bounds.size.height - groupY - 1))
					: 0;
		if (step === 0) return null;
		const next = Math.max(0, Math.min(maxScroll, scrollOffset + step));
		return next === scrollOffset ? null : next;
	}

	function scheduleEdgeScroll(current: Drag) {
		if (scrollFrame !== undefined || edgeScrollTarget(current) === null) return;
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = undefined;
			if (drag !== current || current.released) return;
			const next = edgeScrollTarget(current);
			// The resulting onScroll event schedules the next step, if still needed.
			if (next !== null)
				viewport.scroll()?.scrollTo({ y: next, animated: false });
		});
	}

	function track(current: Drag) {
		const geometry = current.geometry;
		if (!geometry) return;
		previewY.set(
			current.point.y - geometry.group.pagePosition.y - geometry.grabOffset,
		);
		scheduleEdgeScroll(current);
		const { order, from } = current;
		const to = target(
			from,
			current.point,
			geometry.rows,
			geometry.group,
			geometry.clip,
		);
		if ((displacement()?.to ?? from) === to) return;
		if (to === from) {
			displacement.set(null);
			return;
		}
		const row = geometry.rows[from];
		const neighbor = geometry.rows[from + (to > from ? 1 : -1)];
		const distance =
			to > from
				? row.origin.y - neighbor.origin.y
				: row.origin.y +
					row.size.height -
					neighbor.origin.y -
					neighbor.size.height;
		displacement.set({ order, from, to, distance });
	}

	effect(() => {
		if (draggedId() === null) return;
		const offset = viewport.offset();
		const current = drag;
		const geometry = current?.geometry;
		if (
			!current ||
			current.released ||
			!geometry ||
			offset === geometry.scrollOffset
		)
			return;
		geometry.scrollOffset = offset;
		geometry.group = {
			...geometry.group,
			pagePosition: {
				...geometry.group.pagePosition,
				y: geometry.groupTopAtZero - offset,
			},
		};
		untracked(() => track(current));
	});

	return {
		enabled,
		draggedId,
		preview,
		previewY,
		offset: (id: string) => {
			const move = displacement();
			if (!move) return 0;
			const index = move.order.indexOf(id);
			return (move.from < index && index <= move.to) ||
				(move.to <= index && index < move.from)
				? move.distance
				: 0;
		},
		bindGroup: (node: ViewRef) => {
			group = node;
		},
		recordRow: (id: string, bounds: Bounds) => {
			const previous = rows.get(id);
			rows.set(id, bounds);
			if (drag?.geometry && previous && !sameBounds(previous, bounds)) cancel();
		},
		removeRow: (id: string) => {
			rows.delete(id);
			if (drag?.order.includes(id)) cancel();
		},
		start: (
			id: string,
			event: GestureResponderEvent,
			header: ViewRef | null,
		) => {
			const scroll = viewport.scroll();
			const content = viewport.content();
			const order = ids();
			const from = order.indexOf(id);
			if (!enabled() || !group || !scroll || !content || !header || from < 0)
				return;
			const current: Drag = {
				id,
				order,
				from,
				point: { x: event.pageX, y: event.pageY },
				released: false,
			};
			const grabY = event.pageY;
			drag = current;
			draggedId.set(id);
			// Snapshot the stationary rows once. The content frame lets us align
			// the measured group with later scroll offsets, even mid-scroll.
			void Promise.all([
				group.measure(),
				scroll.measure(),
				content.measure(),
				header.measure(),
			]).then(
				([frame, clip, contentFrame, headerFrame]) => {
					if (drag !== current || current.released) return;
					const bounds = order.map((projectId) => rows.get(projectId));
					if (
						!frame ||
						!clip ||
						!contentFrame ||
						!headerFrame ||
						!bounds.every((row) => row !== undefined)
					) {
						cancel();
						return;
					}
					const scrollOffset =
						clip.pagePosition.y - contentFrame.pagePosition.y;
					current.geometry = {
						group: frame,
						clip,
						rows: bounds,
						grabOffset: grabY - headerFrame.pagePosition.y,
						groupTopAtZero: frame.pagePosition.y + scrollOffset,
						scrollOffset,
						maxScroll: Math.max(
							0,
							contentFrame.bounds.size.height - clip.bounds.size.height,
						),
					};
					track(current);
					preview.set({ id, height: headerFrame.bounds.size.height });
				},
				() => {
					if (drag === current) cancel();
				},
			);
			return true;
		},
		track: (event: GestureResponderEvent) => {
			if (!drag || drag.released) return;
			drag.point = { x: event.pageX, y: event.pageY };
			track(drag);
		},
		release: (event: GestureResponderEvent) => {
			const current = drag;
			if (!current || current.released) return;
			const { geometry, order, from } = current;
			const point = { x: event.pageX, y: event.pageY };
			const scroll = viewport.scroll();
			if (!geometry || !group || !scroll) {
				cancel();
				return;
			}
			current.released = true;
			stopEdgeScroll();
			// Use the actual drop coordinates, even if onScroll hasn't arrived yet.
			void Promise.all([group.measure(), scroll.measure()]).then(
				([frame, clip]) => {
					if (drag !== current) return;
					const latest = ids();
					const to =
						enabled() &&
						frame &&
						clip &&
						sameBounds(frame.bounds, geometry.group.bounds) &&
						sameFrame(clip, geometry.clip) &&
						latest.length === order.length &&
						latest.every((id, index) => id === order[index])
							? target(from, point, geometry.rows, frame, clip)
							: from;
					batch(() => {
						cancel();
						if (to !== from) {
							const next = [...order];
							next.splice(from, 1);
							next.splice(to, 0, current.id);
							onOrder(next);
						}
					});
				},
				() => {
					if (drag === current) cancel();
				},
			);
		},
		cancel,
	};
}

export type SidebarProjectSort = ReturnType<typeof createSidebarProjectSort>;

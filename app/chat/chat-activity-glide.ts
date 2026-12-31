import type { Bounds } from "nsh";

import { RowGlideContext } from "../ui/row-glide";

/** An activity's position comes from its list item, but only its header lights up. */
export function createChatActivityGlide(enabled: () => boolean) {
	const glide = RowGlideContext();
	if (!glide) return null;

	let itemTop: number | undefined;
	let header: Bounds | undefined;
	let hovered = false;
	const update = () => {
		if (!hovered || !enabled() || itemTop === undefined || !header) return;
		glide.show({ ...header, origin: { ...header.origin, y: itemTop } });
	};
	return {
		onItemLayout: ({ bounds }: { bounds: Bounds }) => {
			itemTop = bounds.origin.y;
			update();
		},
		headerProps: {
			onLayout: ({ bounds }: { bounds: Bounds }) => {
				header = bounds;
				update();
			},
			onMouseEnter: () => {
				hovered = true;
				update();
			},
			onMouseLeave: () => {
				hovered = false;
				glide.leave();
			},
		},
	};
}

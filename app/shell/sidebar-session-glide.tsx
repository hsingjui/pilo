import type { JSX } from "nsh";
import { RowGlide, RowGlideContext } from "../ui/row-glide";

export const SessionGlideContext = RowGlideContext;

/** One hover highlight that glides between rows without moving the selection. */
export function SessionGlide(props: {
	children?: JSX.Element;
	viewport?: (onScroll: () => void) => JSX.Element;
}) {
	return (
		<RowGlide
			class={
				props.viewport
					? undefined
					: "w-full min-w-0 gap-(--pilo-sidebar-session-gap)"
			}
			pillClass="rounded-md bg-sidebar-hover"
			viewportPillInsetClass="right-2.5 left-1.5"
			viewport={props.viewport}
		>
			{props.children}
		</RowGlide>
	);
}

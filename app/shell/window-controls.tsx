import { Canvas, computed, Path2D, token, View } from "nsh";
import { currentWindow, type WindowControl } from "nsh/desktop";

import { t } from "../state/i18n";
import { classNames } from "../ui/class-names";
import { createHover } from "../ui/hover";
import { tactileTransition } from "../ui/motion";

const GLYPH_VIEWBOX = 14;
const GLYPH_SIZE = 14;

type WindowControlGlyph = "minimize" | "maximize" | "restore" | "close";

const GLYPH_PATHS: Record<WindowControlGlyph, readonly Path2D[]> = {
	minimize: [new Path2D("M 2 7 L 12 7")],
	maximize: [
		new Path2D(
			"M 3.85 2.25 H 10.15 A 1.6 1.6 0 0 1 11.75 3.85 V 10.15 A 1.6 1.6 0 0 1 10.15 11.75 H 3.85 A 1.6 1.6 0 0 1 2.25 10.15 V 3.85 A 1.6 1.6 0 0 1 3.85 2.25 Z",
		),
	],
	restore: [
		new Path2D(
			"M 3.3 4.5 H 8.2 A 1.3 1.3 0 0 1 9.5 5.8 V 10.7 A 1.3 1.3 0 0 1 8.2 12 H 3.3 A 1.3 1.3 0 0 1 2 10.7 V 5.8 A 1.3 1.3 0 0 1 3.3 4.5 Z",
		),
		new Path2D(
			"M 4.5 4.5 V 3.3 A 1.3 1.3 0 0 1 5.8 2 H 10.7 A 1.3 1.3 0 0 1 12 3.3 V 8.2 A 1.3 1.3 0 0 1 10.7 9.5 H 9.5",
		),
	],
	close: [new Path2D("M 2.75 2.75 L 11.25 11.25 M 11.25 2.75 L 2.75 11.25")],
};

export interface WindowControlsProps {
	/**
	 * `"surface"` adapts to the active app theme; `"overlay"` renders light
	 * glyphs for dark full-window overlays such as the image lightbox.
	 */
	tone?: "surface" | "overlay";
}

function WindowControlButton(props: {
	control: WindowControl;
	testID: string;
	label: () => string;
	glyph: () => WindowControlGlyph;
	tone: "surface" | "overlay";
	focused: () => boolean;
	danger?: boolean;
}) {
	const hover = createHover();
	const strokeColor = () => {
		if (props.tone === "overlay") return "#ffffff";
		if (props.danger && hover.hovered()) return token("destructive-foreground");
		return token("foreground");
	};
	const glyphOpacity = () => {
		if (hover.hovered()) return 1;
		if (props.focused()) return 1;
		return props.tone === "overlay" ? 0.6 : 0.55;
	};
	return (
		<View
			testID={props.testID}
			desktop={{ windowControl: props.control }}
			{...hover.props}
			accessible
			accessibilityLabel={props.label()}
			class={classNames(
				"size-7 shrink-0 items-center justify-center rounded-(--pilo-radius-md) active:scale-[0.96]",
				props.danger
					? "hover:bg-destructive active:bg-destructive/90"
					: props.tone === "overlay"
						? "hover:bg-white/15 active:bg-white/25"
						: "hover:bg-hover active:bg-hover/80",
			)}
			style={tactileTransition("background-color, scale")}
		>
			<Canvas
				accessibilityElementsHidden
				style={[
					{
						width: GLYPH_SIZE,
						height: GLYPH_SIZE,
						flexShrink: 0,
						opacity: glyphOpacity(),
					},
					tactileTransition("opacity"),
				]}
				draw={(cx, size) => {
					const glyph = props.glyph();
					cx.scale(size.width / GLYPH_VIEWBOX, size.height / GLYPH_VIEWBOX);
					cx.strokeStyle = strokeColor();
					cx.lineWidth = glyph === "close" ? 1.5 : 1.45;
					cx.lineCap = "round";
					cx.lineJoin = "round";
					for (const path of GLYPH_PATHS[glyph]) {
						cx.stroke(path);
					}
				}}
			/>
		</View>
	);
}

/**
 * Custom title bar window controls for Windows and Linux (`titleBar.controls: "app"`).
 * Native `desktop.windowControl` hit-testing carries out clicks (preserving
 * `closeOnPress` / `exitOnClose` and Windows 11 Snap Layouts).
 */
export function WindowControls(props: WindowControlsProps) {
	const tone = () => props.tone ?? "surface";
	const window = currentWindow();
	const maximized = computed(() => {
		const mode = window.state()?.mode;
		return mode === "maximized" || mode === "fullScreen";
	});
	const focused = computed(() => window.state()?.focused ?? true);

	return (
		<View testID="window-controls" class="shrink-0 flex-row items-center gap-1">
			<WindowControlButton
				control="minimize"
				testID="window-control-minimize"
				label={() => t("app.minimizeWindow")}
				glyph={() => "minimize"}
				tone={tone()}
				focused={focused}
			/>
			<WindowControlButton
				control="maximize"
				testID="window-control-maximize"
				label={() =>
					maximized() ? t("app.restoreWindow") : t("app.maximizeWindow")
				}
				glyph={() => (maximized() ? "restore" : "maximize")}
				tone={tone()}
				focused={focused}
			/>
			<WindowControlButton
				control="close"
				testID="window-control-close"
				label={() => t("app.closeWindow")}
				glyph={() => "close"}
				tone={tone()}
				focused={focused}
				danger
			/>
		</View>
	);
}

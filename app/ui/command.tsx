import {
	cleanup,
	createAnimatedValue,
	effect,
	reduceMotion,
	signal,
	split,
	Text,
	token,
	untracked,
	View,
	type ViewRef,
} from "nsh";
import {
	Command as BaseCommand,
	type CommandEntry,
	type CommandProps as BaseCommandProps,
} from "nsh/base";
import { classNames } from "./class-names";
import { Foreground } from "./foreground";
import { Icon } from "./icon";
import { MOTION, tactileTransition } from "./motion";
import { selectItemSpacing } from "./select-style";

export type { CommandEntry } from "nsh/base";

export interface CommandProps extends BaseCommandProps {
	/** Slide a shared highlight pill behind the active row (default true). */
	glide?: boolean;
	/** Padding and height classes applied to the full-bleed row box when `glide` is enabled. */
	rowClass?: string;
	/** Pill surface classes when `glide` is enabled. */
	pillClass?: string;
}

function renderDefaultItem(item: CommandEntry) {
	return (
		<View class="w-full flex-row items-center gap-(--pilo-command-item-gap)">
			<Text class="font-sans">{item.label}</Text>
			{item.shortcutLabel ? (
				<View class="ml-auto">
					<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) tracking-widest text-muted-foreground">
						{item.shortcutLabel}
					</Text>
				</View>
			) : null}
		</View>
	);
}

export function Command(props: CommandProps) {
	const [local, rest] = split(props, [
		"glide",
		"rowClass",
		"pillClass",
		"testID",
		"class",
		"style",
		"searchBarClass",
		"searchClass",
		"listClass",
		"itemClass",
		"itemStyle",
		"groupClass",
		"separatorClass",
		"renderItem",
		"searchPrefix",
		"empty",
		"separator",
		"onHighlightChange",
		"onQueryChange",
	]);
	const glideEnabled = local.glide !== false;
	const top = createAnimatedValue(0);
	const opacity = createAnimatedValue(0);
	const pillLeft = signal(0);
	const pillWidth = signal(0);
	const pillHeight = signal(0);
	let containerRef: ViewRef | undefined;
	const itemRefs = new Map<string, ViewRef>();
	let highlightedId: string | null = null;
	let visible = false;
	let currentY: number | null = null;
	let currentLeft = 0;
	let currentWidth = 0;
	let currentHeight = 0;
	let measureSeq = 0;
	let disposed = false;

	const fadeTo = (target: number) => {
		if (reduceMotion()) opacity.set(target);
		else {
			void opacity.timing(target, {
				duration: MOTION.duration.tactile,
				easing: MOTION.easing.standardTuple,
			});
		}
	};
	const fadeOut = () => {
		currentY = null;
		if (!visible) return;
		visible = false;
		void top.stop();
		fadeTo(0);
	};
	const dismiss = () => {
		currentY = null;
		visible = false;
		opacity.set(0);
		void top.stop();
	};
	const syncHighlight = (id: string | null) => {
		if (!glideEnabled) return;
		if (!id) {
			measureSeq++;
			fadeOut();
			return;
		}
		const itemRef = itemRefs.get(id);
		if (!containerRef || !itemRef) return;
		const seq = ++measureSeq;
		void Promise.all([containerRef.measure(), itemRef.measure()]).then(
			([containerBox, itemBox]) => {
				if (seq !== measureSeq || disposed || highlightedId !== id) return;
				if (!containerBox || !itemBox) {
					fadeOut();
					return;
				}
				const x = itemBox.pagePosition.x - containerBox.pagePosition.x;
				const y = itemBox.pagePosition.y - containerBox.pagePosition.y;
				const w = itemBox.bounds.size.width;
				const h = itemBox.bounds.size.height;
				if (
					w <= 0 ||
					h <= 0 ||
					y + h <= 0 ||
					y >= containerBox.bounds.size.height
				) {
					dismiss();
					return;
				}
				untracked(() => {
					if (Math.abs(currentLeft - x) >= 0.5) {
						currentLeft = x;
						pillLeft.set(x);
					}
					if (Math.abs(currentWidth - w) >= 0.5) {
						currentWidth = w;
						pillWidth.set(w);
					}
					if (Math.abs(currentHeight - h) >= 0.5) {
						currentHeight = h;
						pillHeight.set(h);
					}
				});
				if (visible) {
					if (currentY !== null && Math.abs(currentY - y) < 0.5) return;
					currentY = y;
					if (reduceMotion()) top.set(y);
					else void top.spring(y, MOTION.spring.crisp);
					return;
				}
				currentY = y;
				opacity.set(0);
				top.set(y);
				visible = true;
				fadeTo(1);
			},
		);
	};

	effect(() => {
		props.items;
		if (highlightedId) untracked(() => syncHighlight(highlightedId));
	});

	cleanup(() => {
		disposed = true;
		measureSeq++;
		itemRefs.clear();
		void top.stop();
		void opacity.stop();
	});

	const drawItem = local.renderItem ?? renderDefaultItem;
	const rowPaddingClass =
		local.rowClass ?? "min-h-(--pilo-command-item-height) px-2.5 py-2";

	const command = (
		<BaseCommand
			{...rest}
			testID={glideEnabled ? undefined : local.testID}
			class={
				glideEnabled
					? "h-full w-full flex-col overflow-hidden bg-transparent text-popover-foreground font-sans"
					: classNames(
							"h-full w-full flex-col overflow-hidden bg-popover text-popover-foreground font-sans",
							local.class,
						)
			}
			style={glideEnabled ? undefined : local.style}
			searchBarClass={classNames(
				"h-(--pilo-command-input-height) shrink-0 flex-row items-center gap-3 border-b border-border bg-popover px-4",
				local.searchBarClass,
			)}
			searchClass={classNames(
				"h-full flex-1 bg-transparent text-sm text-(length:--pilo-ui-text-sm) outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
				local.searchClass,
			)}
			// Margin instead of padding on the inner Scroll avoids inflating its
			// scroll content size and showing a scrollbar when all rows fit.
			listClass={local.listClass ?? "max-h-72 m-1"}
			itemClass={classNames(
				glideEnabled
					? "group flex-col items-stretch justify-center rounded-(--pilo-radius-md) text-sm text-(length:--pilo-ui-text-sm) text-foreground outline-hidden hover:text-hover-foreground focus:text-hover-foreground disabled:opacity-50"
					: "group flex-col items-stretch justify-center min-h-(--pilo-command-item-height) rounded-(--pilo-radius-md) px-2.5 py-2 text-sm text-(length:--pilo-ui-text-sm) text-foreground outline-hidden hover:bg-hover focus:bg-hover hover:text-hover-foreground focus:text-hover-foreground disabled:opacity-50",
				local.itemClass,
			)}
			itemStyle={[
				selectItemSpacing(),
				tactileTransition(glideEnabled ? "color" : "background-color, color"),
				local.itemStyle,
			]}
			groupClass={classNames(
				"px-2 py-1.5 text-xs text-(length:--pilo-ui-text-xs) font-medium text-muted-foreground",
				local.groupClass,
			)}
			separatorClass={classNames("h-px bg-border", local.separatorClass)}
			separator={local.separator ?? false}
			searchPrefix={
				local.searchPrefix ?? (
					<Icon name="Search" size={16} color={token("muted-foreground")} />
				)
			}
			onHighlightChange={(event) => {
				highlightedId = event.highlighted;
				syncHighlight(event.highlighted);
				local.onHighlightChange?.(event);
			}}
			onQueryChange={(event) => {
				if (highlightedId) syncHighlight(highlightedId);
				local.onQueryChange?.(event);
			}}
			renderItem={
				glideEnabled
					? (entry) => {
							let rowRef: ViewRef | undefined;
							cleanup(() => {
								if (itemRefs.get(entry.id) === rowRef) {
									itemRefs.delete(entry.id);
								}
							});
							return (
								<View
									ref={(ref) => {
										rowRef = ref;
										itemRefs.set(entry.id, ref);
									}}
									class={classNames(
										"w-full flex-col justify-center",
										rowPaddingClass,
									)}
									onLayout={() => {
										if (highlightedId === entry.id) syncHighlight(entry.id);
									}}
									onMouseMove={() => {
										if (!visible && highlightedId === entry.id) {
											syncHighlight(entry.id);
										}
									}}
								>
									{drawItem(entry)}
								</View>
							);
						}
					: drawItem
			}
			empty={
				local.empty ? (
					<View class="items-center py-6 text-sm text-(length:--pilo-ui-text-sm)">
						{local.empty}
					</View>
				) : undefined
			}
		/>
	);

	return (
		<Foreground.Provider value={() => token("popover-foreground")}>
			{glideEnabled ? (
				<View
					testID={local.testID}
					ref={(ref) => {
						containerRef = ref;
					}}
					class={classNames(
						"relative h-full w-full flex-col overflow-hidden bg-popover text-popover-foreground font-sans",
						local.class,
					)}
					style={local.style}
					onWheel={() => {
						measureSeq++;
						dismiss();
					}}
				>
					<View
						class={classNames(
							"pointer-events-none absolute top-0",
							local.pillClass ?? "rounded-(--pilo-radius-md) bg-hover",
						)}
						style={{
							left: pillLeft(),
							width: pillWidth(),
							height: pillHeight(),
							opacity,
							transform: [{ translateY: top }],
						}}
					/>
					{command}
				</View>
			) : (
				command
			)}
		</Foreground.Provider>
	);
}

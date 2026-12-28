import {
	effect,
	keymap,
	platform,
	signal,
	split,
	Text,
	token,
	View,
	windowSize,
} from "nsh";
import {
	type CommandItem,
	type CommandRef,
	type OpenChangeReason,
	Select as BaseSelect,
	type SelectProps as BaseSelectProps,
} from "nsh/base";
import { classNames } from "./class-names";
import { Command } from "./command";
import { Icon } from "./icon";
import type { fieldSizes } from "./input";
import { popupMotionStyles, tactileTransition } from "./motion";
import { Popover } from "./popover";
import { selectItemSpacing, selectListMaxHeight } from "./select-style";
import { SelectTrigger } from "./select-trigger";
import { styleVar } from "./theme-style";

export {
	SELECT_LIST_MAX_HEIGHT,
	selectItemSpacing,
	selectListMaxHeight,
} from "./select-style";

export interface SelectProps extends BaseSelectProps {
	/** The default trigger's height, as Input's: `sm` for compact rows such as settings. */
	size?: keyof typeof fieldSizes;
}

export function Select(props: SelectProps) {
	const [local, rest] = split(props, [
		"class",
		"value",
		"defaultValue",
		"onChange",
		"open",
		"defaultOpen",
		"onOpenChange",
		"presentation",
		"trigger",
		"popupClass",
		"popupStyle",
		"popupStartingStyle",
		"popupEndingStyle",
		"listClass",
		"listStyle",
		"itemClass",
		"itemStyle",
		"groupClass",
		"searchClass",
		"renderItem",
		"renderGroup",
		"size",
	]);
	const value = signal(local.defaultValue ?? null);
	const ownOpen = signal(local.defaultOpen ?? false);
	const triggerWidth = signal<number | undefined>(undefined);
	let commandRef: CommandRef | undefined;
	const current = () => (local.value === undefined ? value() : local.value);
	const isOpen = () =>
		props.disabled
			? false
			: local.open === undefined
				? ownOpen()
				: Boolean(local.open);
	const title = () =>
		props.items?.find((item) => item.value === current())?.title;
	const setOpen = (next: boolean, reason: OpenChangeReason) => {
		if (local.open === undefined) ownOpen.set(next);
		local.onOpenChange?.({ open: next, reason });
	};

	const useCommandPopover =
		platform.idiom !== "terminal" &&
		!props.cleanable &&
		!props.cover &&
		local.presentation !== "sheet";

	if (useCommandPopover) {
		effect(() => {
			if (!isOpen()) return;
			const close = () => setOpen(false, "focus");
			// Close the list without consuming native focus navigation.
			return keymap.bind(
				{ tab: close, "shift+tab": close },
				{ when: "always", passThrough: true },
			);
		});
		const commandItems = (): CommandItem[] =>
			(props.items ?? []).map((item) => ({
				id: item.value,
				label: item.title,
				group: item.group,
				keywords: item.keywords,
				disabled: item.disabled,
				checked: item.value === current(),
			}));
		return (
			<Popover
				class={classNames("min-w-0 max-w-full", local.class)}
				open={isOpen()}
				onOpenChange={(event) => {
					if (props.disabled) return;
					if (local.open === undefined) ownOpen.set(event.open);
					local.onOpenChange?.(event);
				}}
				onOpen={() => {
					commandRef?.focus();
					const selected = current();
					if (
						selected &&
						props.items?.some(
							(item) => item.value === selected && !item.disabled,
						)
					) {
						commandRef?.highlight(selected);
					}
					rest.onOpen?.();
				}}
				onClose={rest.onClose}
				onCancel={rest.onCancel}
				placement={rest.placement ?? "bottom"}
				align={rest.align ?? "start"}
				offset={rest.offset ?? 4}
				margin={rest.margin}
				popupClass={classNames("p-0 overflow-hidden", local.popupClass)}
				popupStyle={[
					{
						minWidth: triggerWidth(),
						maxWidth: Math.max(triggerWidth() ?? 0, windowSize().width - 32),
					},
					local.popupStyle,
				]}
				popupStartingStyle={local.popupStartingStyle}
				popupEndingStyle={local.popupEndingStyle}
				trigger={
					local.trigger ?? (
						<SelectTrigger
							testID={rest.testID}
							accessibilityLabel={rest.accessibilityLabel ?? undefined}
							size={local.size}
							open={isOpen()}
							disabled={props.disabled}
							value={title()}
							placeholder={props.placeholder}
							onLayout={({ bounds }) => triggerWidth.set(bounds.size.width)}
						/>
					)
				}
			>
				<Command
					ref={(ref) => {
						commandRef = ref;
					}}
					items={commandItems()}
					searchable={Boolean(props.searchable)}
					autoFocus
					query={props.query}
					defaultQuery={props.defaultQuery}
					placeholder={props.searchPlaceholder}
					searchAccessibilityLabel={props.searchAccessibilityLabel}
					accessibilityLabel={rest.accessibilityLabel}
					searchBarClass="h-9 gap-2 px-2.5"
					searchClass={local.searchClass}
					listClass={classNames("m-(--pilo-select-padding)", local.listClass)}
					listStyle={[{ maxHeight: selectListMaxHeight() }, local.listStyle]}
					rowClass="min-h-(--pilo-select-item-height) px-2 py-1.5"
					pillClass="rounded-(--pilo-select-item-radius) bg-hover"
					itemClass={classNames(
						"rounded-(--pilo-select-item-radius) text-sm text-(length:--pilo-ui-text-sm) checked:bg-(--pilo-select-checked-background)",
						local.itemClass,
					)}
					itemStyle={[selectItemSpacing(), local.itemStyle]}
					groupClass={classNames(
						"px-2 py-1.5 text-xs text-(length:--pilo-ui-text-xs) font-medium text-muted-foreground",
						local.groupClass,
					)}
					empty={props.empty}
					onQueryChange={props.onQueryChange}
					onSelect={({ id }) => {
						if (id !== current()) {
							if (local.value === undefined) value.set(id);
							local.onChange?.({ value: id });
						}
						setOpen(false, "select");
					}}
					onCancel={() => {
						setOpen(false, "cancel");
						rest.onCancel?.();
					}}
					renderGroup={
						local.renderGroup
							? (group) => local.renderGroup!({ title: group.heading })
							: undefined
					}
					renderItem={(entry) =>
						local.renderItem ? (
							local.renderItem({
								value: entry.id,
								title: entry.label,
								disabled: entry.disabled,
								index:
									props.items?.findIndex((item) => item.value === entry.id) ??
									-1,
								group: entry.group,
							})
						) : (
							<View class="w-full min-w-0 flex-row items-center gap-2">
								<Text class="font-sans min-w-0 flex-1 truncate">
									{entry.label}
								</Text>
								<Icon
									name="Check"
									size={14}
									class={classNames(
										"shrink-0",
										entry.checked ? "opacity-100" : "opacity-0",
									)}
									style={tactileTransition("opacity")}
									color={token("popover-foreground")}
								/>
							</View>
						)
					}
				/>
			</Popover>
		);
	}

	const motion = () => popupMotionStyles();
	return (
		<BaseSelect
			cover={false}
			offset={4}
			{...rest}
			presentation={local.presentation}
			class={classNames("min-w-0 max-w-full", local.class)}
			value={current()}
			open={local.open}
			defaultOpen={local.defaultOpen}
			onOpenChange={(event) => {
				if (local.open === undefined) ownOpen.set(event.open);
				local.onOpenChange?.(event);
			}}
			onChange={(event) => {
				value.set(event.value);
				local.onChange?.(event);
			}}
			trigger={
				local.trigger ?? (
					<SelectTrigger
						size={local.size}
						open={isOpen()}
						disabled={props.disabled}
						value={title()}
						placeholder={props.placeholder}
					/>
				)
			}
			popupClass={classNames(
				"overflow-hidden rounded-(--pilo-floating-radius) border border-border bg-popover text-popover-foreground text-sm text-(length:--pilo-ui-text-sm) font-sans",
				// Keep padding off the inner Scroll: nsh Scroll adds padding to its
				// content size, causing a scrollbar even when all items fit.
				!props.searchable && "p-(--pilo-select-padding)",
				local.popupClass,
			)}
			popupStyle={[
				motion().popupStyle,
				{
					boxShadow: styleVar("pilo-shadow-floating"),
					zIndex: token("z-popover"),
				},
				local.popupStyle,
			]}
			popupStartingStyle={[
				motion().popupStartingStyle,
				local.popupStartingStyle,
			]}
			popupEndingStyle={[motion().popupEndingStyle, local.popupEndingStyle]}
			listClass={classNames(
				props.searchable && "m-(--pilo-select-padding)",
				local.listClass,
			)}
			listStyle={[{ maxHeight: selectListMaxHeight() }, local.listStyle]}
			itemClass={classNames(
				"group flex-col items-stretch justify-center min-w-0 min-h-(--pilo-select-item-height) rounded-(--pilo-select-item-radius) px-2 py-1.5 text-sm text-(length:--pilo-ui-text-sm) font-sans focus:bg-hover focus:text-hover-foreground selected:bg-(--pilo-select-checked-background) disabled:opacity-50",
				local.itemClass,
			)}
			itemStyle={[
				selectItemSpacing(),
				tactileTransition("background-color, color"),
				local.itemStyle,
			]}
			groupClass={classNames(
				"px-2 py-1.5 text-xs text-(length:--pilo-ui-text-xs) font-medium text-muted-foreground",
				local.groupClass,
			)}
			searchClass={classNames(
				"h-8 flex-1 bg-transparent px-3 text-sm text-(length:--pilo-ui-text-sm) outline-hidden placeholder:text-muted-foreground border-b border-border",
				local.searchClass,
			)}
			renderGroup={local.renderGroup}
			renderItem={
				local.renderItem ??
				((item) => (
					<View class="w-full min-w-0 flex-row items-center gap-2">
						<Text class="font-sans min-w-0 flex-1 truncate">{item.title}</Text>
						<Icon
							name="Check"
							size={14}
							class="shrink-0 opacity-0 group-selected:opacity-100"
							style={tactileTransition("opacity")}
							color={token("popover-foreground")}
						/>
					</View>
				))
			}
		/>
	);
}

import { computed, split, token, View, type ViewProps } from "nsh";

import { classNames } from "../ui/class-names";
import { focusRingStyle } from "../ui/focus-ring-style";
import { Foreground } from "../ui/foreground";
import { tactileTransition } from "../ui/motion";
import { ChatActivityPreview } from "./chat-activity-preview";
import {
	ChatDisclosureAction,
	type ChatDisclosureScrollTarget,
} from "./chat-expansion";

export interface ChatDisclosureRowProps extends Omit<ViewProps, "onPress"> {
	/** Whether what it discloses shows; `undefined` for a row with nothing to disclose. */
	expanded?: boolean;
	/** Expansion key in `ChatExpansion`, used to resume bottom-following on collapse. */
	disclosureKey?: string;
	/** Resolves the inline header to scroll back to when collapsing from afar. */
	scrollTarget?: () => ChatDisclosureScrollTarget | undefined;
	/** The row's text and icons color: muted, or destructive for a failure. */
	tone?: "muted" | "destructive";
	previewText?: () => string | null;
	gliding?: boolean;
	onPress?: () => void;
}

/**
 * A row of a reply's work that opens what it summarizes (the WebUI's
 * process rows): full width, muted, a hover background. It is the
 * disclosure's trigger as `Collapsible` describes one, a view with the
 * button role that takes the press and tells screen readers whether it is
 * expanded (`nsh/base`'s `Button` has no expanded state). A row with
 * nothing to open is disabled and shows no hover.
 */
export function ChatDisclosureRow(props: ChatDisclosureRowProps) {
	const [local, rest] = split(props, [
		"expanded",
		"disclosureKey",
		"scrollTarget",
		"tone",
		"previewText",
		"gliding",
		"class",
		"disabled",
		"onPress",
		"children",
	]);
	const disclose = ChatDisclosureAction();
	const previewText = local.previewText;
	const hasPreview = computed(() => Boolean(previewText?.()));
	const color = () =>
		token(local.tone === "destructive" ? "destructive" : "muted-foreground");
	const row = () => (
		<View
			{...rest}
			role="button"
			disabled={local.disabled}
			accessibilityState={
				local.expanded === undefined
					? { disabled: local.disabled }
					: { expanded: local.expanded, disabled: local.disabled }
			}
			class={classNames(
				"-mx-1 min-h-6 flex-row items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0.5",
				local.disabled || local.gliding ? undefined : "hover:bg-hover",
				local.class,
			)}
			style={[
				tactileTransition("background-color"),
				rest.style,
				// Keep nsh from showing a second hint on truncated text.
				hasPreview() ? { pointerEvents: "box-only" } : undefined,
			]}
			focusVisibleStyle={focusRingStyle(token("ring"), undefined, undefined, {
				width: 2,
			})}
			onPress={() => {
				const onPress = local.onPress;
				if (!onPress) return;
				disclose(onPress, {
					expanding: local.expanded !== true,
					key: local.disclosureKey,
					scrollTarget: local.scrollTarget?.(),
				});
			}}
		>
			{local.children}
		</View>
	);
	return (
		<Foreground.Provider value={color}>
			{previewText ? (
				<ChatActivityPreview text={previewText} trigger={row()} />
			) : (
				row()
			)}
		</Foreground.Provider>
	);
}

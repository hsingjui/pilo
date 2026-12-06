import {
	type Accessor,
	cleanup,
	Scroll,
	signal,
	Text,
	token,
	View,
	windowSize,
} from "nsh";

import { t } from "../state/i18n";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { Icon } from "../ui/icon";
import { Input } from "../ui/input";
import { scrollbarLook } from "../ui/scrollbar";
import { Textarea } from "../ui/textarea";
import { textTooltip } from "../ui/tooltip";
import {
	ChatExtensionUi,
	type ExtensionUiResponse as Response,
	type PendingDialog,
} from "./chat-extension-ui";

export { ChatExtensionUi } from "./chat-extension-ui";

export function ChatExtensionPrompt(props: {
	ui: ChatExtensionUi;
	sessionKey: Accessor<string | null>;
	availableHeight?: Accessor<number>;
	inputFontSize?: Accessor<number>;
	disabled?: Accessor<boolean>;
}) {
	return (
		<Each
			of={props.ui.dialog(props.sessionKey() ?? undefined)}
			key={(dialog) => dialog.id}
		>
			{(dialog) => <ExtensionPrompt {...props} dialog={dialog()} />}
		</Each>
	);
}

const SPLIT_PREVIEW_MIN_WIDTH = 520;

function ExtensionPrompt(props: {
	ui: ChatExtensionUi;
	dialog: PendingDialog;
	availableHeight?: Accessor<number>;
	inputFontSize?: Accessor<number>;
	disabled?: Accessor<boolean>;
}) {
	const { request, id, expiresAtMs } = props.dialog;
	const [heading, ...titleLines] = (request.title ?? "").trim().split(/\r?\n/);
	const title = () => heading || t("chat.extensionPromptTitle");
	// The ask-user-question RPC fallback combines the short header and question.
	const promptHeading =
		request.method === "select" || request.method === "input"
			? /^\[([^\]]+)\]\s+(.+)$/.exec(heading)
			: null;
	const titleBody = titleLines.join("\n").trim();
	// The ask-user-question RPC fallback appends plain-text previews to the select title.
	const [details, ...previewParts] =
		request.method === "select"
			? titleBody.split(/^--- (\d+\. .+) preview ---\n/m)
			: [titleBody];
	const previews = previewParts.flatMap((label, index) => {
		if (index % 2 !== 0) return [];
		const text = previewParts[index + 1].trimEnd();
		// A preview may end mid-fence because the RPC fallback caps its length.
		const fence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1[ \t]*)?$/.exec(
			text,
		);
		return [
			{
				index: Number.parseInt(label, 10) - 1,
				label,
				text: fence?.[2] ?? text,
			},
		];
	});
	// The RPC fallback flattens each option into "N. label — description".
	const optionRows = request.options.map((value, index) => {
		const parts = value.startsWith(`${index + 1}. `)
			? /^(.+?) — ([\s\S]+)$/.exec(value)
			: null;
		return { value, label: parts?.[1] ?? value, description: parts?.[2] };
	});
	const splitPreview = signal(false);
	const previewOption = signal(previews[0]?.index ?? 0);
	const value = signal(request.prefill ?? "");
	const inputStyle = () =>
		props.inputFontSize ? { fontSize: props.inputFontSize() } : undefined;
	const remainingSeconds = signal(
		expiresAtMs ? Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)) : 0,
	);
	if (expiresAtMs) {
		const interval = setInterval(() => {
			const next = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
			remainingSeconds.set(next);
			if (next === 0) clearInterval(interval);
		}, 1000);
		cleanup(() => clearInterval(interval));
	}
	const disabled = () => Boolean(props.disabled?.()) || props.ui.busy(id);
	const respond = (response: Response) => {
		if (!disabled()) void props.ui.respond(props.dialog, response);
	};
	const cancel = () =>
		respond(
			request.method === "confirm" ? { confirmed: false } : { cancelled: true },
		);
	const confirm = () =>
		respond(
			request.method === "confirm" ? { confirmed: true } : { value: value() },
		);
	const touch = Boolean(props.availableHeight);
	const actionClass = touch ? "min-h-11" : "min-h-8";
	const scrollMaxHeight = () =>
		Math.min(240, (props.availableHeight?.() ?? windowSize().height) * 0.3);
	return (
		<View
			testID="chat-extension-prompt"
			onLayout={({ bounds }) =>
				splitPreview.set(
					previews.length > 0 && bounds.size.width >= SPLIT_PREVIEW_MIN_WIDTH,
				)
			}
			class="mb-1 w-full min-w-0 shrink-0 overflow-hidden rounded-(--pilo-composer-radius) border border-(--pilo-composer-border) bg-(--pilo-composer-background)"
		>
			<View class="min-w-0 flex-row items-start gap-2 pl-4 pr-1 pt-1">
				<View class="w-0 min-w-0 flex-1 gap-1 pt-2 pb-1" role="alert">
					{promptHeading ? (
						<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
							{promptHeading[1]}
						</Text>
					) : null}
					<Text
						class="font-sans text-sm text-(length:--pilo-ui-text-sm) font-semibold leading-snug text-foreground"
						style={{ numberOfLines: 0 }}
					>
						{promptHeading ? promptHeading[2] : title}
					</Text>
				</View>
				<Button
					variant="ghost"
					size="icon"
					class={touch ? "size-11 shrink-0" : "size-7 shrink-0"}
					accessibilityLabel={t("common.cancel")}
					tooltip={touch ? undefined : textTooltip(() => t("common.cancel"))}
					disabled={disabled()}
					onPress={cancel}
				>
					<Icon
						name="X"
						size={touch ? 16 : 14}
						color={token("muted-foreground")}
					/>
				</Button>
			</View>
			<View
				class={splitPreview() ? "min-w-0 flex-row" : "min-w-0"}
				style={splitPreview() ? { height: scrollMaxHeight() } : undefined}
			>
				<Scroll
					class={splitPreview() ? "w-0 min-h-0 min-w-0 flex-1" : "min-h-0"}
					contentClass="gap-0.5 px-2 py-1.5"
					style={{ maxHeight: scrollMaxHeight() }}
					bounces={false}
					scrollbar={{ vertical: scrollbarLook() }}
				>
					{details ? (
						<Text class="px-2 font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
							{details.trimEnd()}
						</Text>
					) : null}
					{request.message ? (
						<Text class="px-2 font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
							{request.message}
						</Text>
					) : null}
					{request.method === "select"
						? optionRows.map(({ value, label, description }, index) => (
								<View onFocusIn={() => previewOption.set(index)}>
									<Button
										variant="ghost"
										size="sm"
										class={classNames(
											"h-auto min-w-0 justify-start px-2 py-1.5",
											actionClass,
											splitPreview() && previewOption() === index && "bg-hover",
										)}
										accessibilityLabel={value}
										disabled={disabled()}
										onMouseEnter={() => previewOption.set(index)}
										onPress={() => respond({ value })}
									>
										<View class="min-w-0 flex-1 gap-0.5">
											<Text
												class={classNames(
													"whitespace-normal text-left leading-snug",
													description ? "font-medium" : "font-normal",
												)}
												style={{ numberOfLines: 0 }}
											>
												{label}
											</Text>
											{description ? (
												<Text
													class="whitespace-normal text-left font-normal leading-snug text-muted-foreground"
													style={{ numberOfLines: 0 }}
												>
													{description}
												</Text>
											) : null}
										</View>
									</Button>
								</View>
							))
						: null}
					{() =>
						!splitPreview() && previews.length ? (
							<View class="min-w-0 gap-2 px-1 pt-1 pb-1">
								{previews.map((preview) => (
									<ExtensionPromptPreview {...preview} />
								))}
							</View>
						) : null
					}
					{request.method === "input" ? (
						<Input
							accessibilityLabel={title()}
							value={value()}
							placeholder={request.placeholder ?? undefined}
							disabled={disabled()}
							style={inputStyle()}
							onChange={({ value: next }) => value.set(next)}
							onSubmit={confirm}
						/>
					) : request.method === "editor" ? (
						<Textarea
							rows={3}
							accessibilityLabel={title()}
							value={value()}
							disabled={disabled()}
							style={inputStyle()}
							onChange={({ value: next }) => value.set(next)}
						/>
					) : null}
				</Scroll>
				{() => {
					if (!splitPreview()) return null;
					const preview = previews.find(
						({ index }) => index === previewOption(),
					);
					return (
						<Scroll
							class="w-0 min-h-0 min-w-0 flex-1 border-l border-(--pilo-composer-border)"
							contentClass="px-2 py-1.5"
							style={{ maxHeight: scrollMaxHeight() }}
							bounces={false}
							scrollbar={{ vertical: scrollbarLook() }}
						>
							{preview ? (
								<ExtensionPromptPreview {...preview} />
							) : (
								<Text class="px-1 py-2 font-sans text-xs text-(length:--pilo-ui-text-xs) text-muted-foreground">
									{() => t("chat.extensionNoPreview")}
								</Text>
							)}
						</Scroll>
					);
				}}
			</View>
			{request.method !== "select" || expiresAtMs ? (
				<View class="min-w-0 flex-row items-center justify-end gap-2 border-t border-(--pilo-composer-border) px-3 py-1">
					{expiresAtMs ? (
						<Text class="min-w-0 flex-1 font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
							{() => {
								const seconds = remainingSeconds();
								return seconds > 0
									? t("chat.extensionTimeoutSeconds", { seconds })
									: "";
							}}
						</Text>
					) : null}
					{request.method !== "select" ? (
						<Button
							size="sm"
							class={actionClass}
							disabled={disabled()}
							onPress={confirm}
						>
							<Text>{() => t("common.confirm")}</Text>
						</Button>
					) : null}
				</View>
			) : null}
		</View>
	);
}

function ExtensionPromptPreview(props: { label: string; text: string }) {
	return (
		<View class="min-w-0 overflow-hidden rounded-md border border-code-border bg-code-background">
			<Text class="border-b border-code-border px-2 py-1 font-sans text-xs text-(length:--pilo-ui-text-xs) font-medium text-muted-foreground">
				{props.label}
			</Text>
			<Scroll
				horizontal
				class="w-full min-w-0 shrink-0"
				contentClass="shrink-0 px-2 py-1.5"
				bounces={false}
				scrollbar={{ mode: "always", horizontal: scrollbarLook("horizontal") }}
			>
				<Text
					class="font-mono text-xs text-(length:--pilo-ui-text-xs) leading-snug text-code-foreground"
					style={{ width: "max-content" }}
				>
					{props.text}
				</Text>
			</Scroll>
		</View>
	);
}

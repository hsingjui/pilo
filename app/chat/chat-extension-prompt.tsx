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

import { parseChatSessionKey } from "@shared/api/chat-session-key";
import { userErrorMessage } from "@shared/app-error";
import type { HostClient } from "@shared/api/host-client";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import {
	PI_MODEL_CATALOG_ERROR_TITLE,
	PI_MODEL_CATALOG_TITLE,
	PI_MODEL_PROBE_SESSION_PREFIX,
} from "@shared/pi-model-catalog-extension";
import type { ComposerStore, ComposerTarget } from "../composer/composer-store";
import type { AppToasts } from "../shell/app-toasts";
import { t } from "../shell/i18n";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { Icon } from "../ui/icon";
import { Input } from "../ui/input";
import { scrollbarLook } from "../ui/scrollbar";
import { Textarea } from "../ui/textarea";
import { textTooltip } from "../ui/tooltip";

type Request = Extract<PiloClientEvent, { type: "extension_ui_request" }>;
type Response =
	| { value: string }
	| { confirmed: boolean }
	| { cancelled: true };
type Approval = {
	server: string;
	result: Promise<boolean>;
	finish: (approved: boolean) => void;
};

type PendingDialog = {
	id: string;
	target: ComposerTarget;
	request: Request;
	approval?: Approval;
	expiresAtMs?: number;
	timer?: ReturnType<typeof setTimeout>;
};

function projectMcpServer(request: Request): string | undefined {
	if (
		request.method !== "confirm" ||
		!request.message?.startsWith("Project config:")
	)
		return undefined;
	return (
		request.title
			?.match(/^Allow project MCP server [“"](.+?)[”"]\?$/)?.[1]
			?.trim() || undefined
	);
}

export class ChatExtensionUi {
	private readonly pending = signal<readonly PendingDialog[]>([]);
	private readonly responding = signal<ReadonlySet<string>>(new Set());
	private readonly approvals = new Map<string, PendingDialog>();
	private readonly stoppedStartup = new Set<string>();
	private disposed = false;

	constructor(
		private readonly client: Pick<
			HostClient,
			"sendChatCommand" | "approveProjectMcpServer"
		>,
		private readonly toasts: AppToasts,
	) {}

	dialog(sessionKey: string | undefined) {
		return this.pending()
			.filter((dialog) => dialog.target.sessionKey === sessionKey)
			.slice(0, 1);
	}

	hasPending(sessionKey: string) {
		return this.pending().some(
			(dialog) => dialog.target.sessionKey === sessionKey,
		);
	}

	/** Only the accepted event can notify; replays of the same pending dialog cannot. */
	isPendingRequest(request: Request) {
		return this.pending().some((dialog) => dialog.request === request);
	}

	beginStartup(sessionKey: string) {
		this.stoppedStartup.delete(sessionKey);
	}

	cancelStartupApproval(sessionKey: string) {
		this.stoppedStartup.add(sessionKey);
		const dialog = this.approvals.get(sessionKey);
		if (!dialog) return;
		dialog.approval?.finish(false);
		this.approvals.delete(sessionKey);
		this.remove(dialog);
	}

	backgroundDialog(activeSessionKey: string | undefined): PendingDialog | null {
		return (
			this.pending().find(
				(dialog) => dialog.target.sessionKey !== activeSessionKey,
			) ?? null
		);
	}

	busy(id: string) {
		return this.responding().has(id);
	}

	receive(event: PiloClientEvent, composer: ComposerStore) {
		if (this.disposed || !event.sessionKey) return;
		if (event.type === "process_state" || event.type === "pi_reattached") {
			for (const dialog of this.pending()) {
				if (dialog.target.sessionKey !== event.sessionKey || dialog.approval)
					continue;
				if (
					dialog.request.generation < event.generation ||
					(event.type === "process_state" && event.state === "starting") ||
					(dialog.request.generation === event.generation &&
						(event.type === "pi_reattached" ||
							event.state === "stopped" ||
							event.state === "failed"))
				) {
					this.remove(dialog);
				}
			}
			return;
		}
		if (event.type === "rpc_message") {
			const { message } = event;
			if (
				typeof message === "object" &&
				message !== null &&
				"type" in message &&
				message.type === "extension_ui_response" &&
				"id" in message &&
				typeof message.id === "string"
			) {
				const id = JSON.stringify([
					event.sessionKey,
					event.generation,
					message.id,
				]);
				const dialog = this.pending().find((dialog) => dialog.id === id);
				if (dialog && !dialog.approval) this.remove(dialog);
			}
			return;
		}
		if (event.type !== "extension_ui_request") return;
		// The model probe answers these confirmations itself; they are not chat prompts.
		if (
			event.method === "confirm" &&
			(event.title === PI_MODEL_CATALOG_TITLE ||
				event.title === PI_MODEL_CATALOG_ERROR_TITLE) &&
			parseChatSessionKey(event.sessionKey)?.[1].startsWith(
				PI_MODEL_PROBE_SESSION_PREFIX,
			)
		)
			return;
		const active = composer.target();
		if (event.method === "set_editor_text") {
			if (active?.sessionKey === event.sessionKey && event.text !== null)
				composer.setValue(event.text);
			return;
		}
		if (!["select", "confirm", "input", "editor"].includes(event.method))
			return;
		// Keep background prompts for their own chat, never answer through the active chat.
		const projectId =
			event.projectId ??
			(active?.sessionKey === event.sessionKey ? active.projectId : undefined);
		if (!projectId) return;
		const id = JSON.stringify([event.sessionKey, event.generation, event.id]);
		if (this.pending().some((dialog) => dialog.id === id)) return;

		const server = projectMcpServer(event);
		if (server && this.stoppedStartup.has(event.sessionKey)) return;
		const existing = this.approvals.get(event.sessionKey);
		if (
			server &&
			existing?.approval?.server === server &&
			(existing.request.id === event.id || this.pending().includes(existing))
		)
			return;
		let approval: Approval | undefined;
		if (server) {
			let finish!: Approval["finish"];
			const result = new Promise<boolean>((resolve) => {
				finish = resolve;
			});
			approval = { server, result, finish };
		}
		const dialog: PendingDialog = {
			id,
			target: { sessionKey: event.sessionKey, projectId },
			request: event,
			approval,
			expiresAtMs:
				event.timeout !== null && event.timeout > 0
					? Date.now() + event.timeout
					: undefined,
		};
		if (approval) this.approvals.set(event.sessionKey, dialog);
		if (event.timeout !== null && event.timeout > 0) {
			dialog.timer = setTimeout(() => {
				if (!this.busy(id)) {
					approval?.finish(false);
					this.remove(dialog);
				}
			}, event.timeout);
		}
		this.pending.update((pending) => [...pending, dialog]);
	}

	/** A project approval can outlive the Pi process that requested it. */
	async waitForStartupApproval(sessionKey: string) {
		const dialog = this.approvals.get(sessionKey);
		if (!dialog?.approval) return false;
		const approved = await dialog.approval.result;
		if (this.approvals.get(sessionKey) === dialog)
			this.approvals.delete(sessionKey);
		return approved && !this.disposed;
	}

	async respond(dialog: PendingDialog, response: Response) {
		if (this.busy(dialog.id) || !this.pending().includes(dialog)) return;
		this.responding.update((ids) => new Set(ids).add(dialog.id));
		const { approval, request, target } = dialog;
		try {
			if (approval) {
				const approved = "confirmed" in response && response.confirmed;
				if (approved)
					await this.client.approveProjectMcpServer(
						target.projectId,
						approval.server,
					);
				approval.finish(approved);
			} else {
				// Pi uses the original request ID and does not send a normal RPC reply.
				await this.client.sendChatCommand(target.sessionKey, {
					type: "extension_ui_response",
					id: request.id,
					...response,
				});
			}
			this.remove(dialog);
		} catch (error) {
			if (!this.pending().includes(dialog)) return;
			if (
				approval ||
				(dialog.expiresAtMs && dialog.expiresAtMs <= Date.now())
			) {
				approval?.finish(false);
				this.remove(dialog);
			}
			this.toasts.show({
				variant: "error",
				title: t("chat.respondExtensionFailed"),
				description: userErrorMessage(error),
			});
		} finally {
			this.responding.update((ids) => {
				const next = new Set(ids);
				next.delete(dialog.id);
				return next;
			});
		}
	}

	dispose() {
		this.disposed = true;
		for (const dialog of this.pending()) this.remove(dialog);
		for (const dialog of this.approvals.values())
			dialog.approval?.finish(false);
		this.approvals.clear();
		this.stoppedStartup.clear();
	}

	private remove(dialog: PendingDialog) {
		clearTimeout(dialog.timer);
		this.pending.update((pending) => pending.filter((item) => item !== dialog));
	}
}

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

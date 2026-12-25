import { Check, Clock, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { isTouchViewport } from "../remote/viewport";
import type {
	PendingExtensionDialog,
	WebExtensionUiStore,
} from "../remote/web-extension-ui";
import { Button } from "../ui";
import { parseExtensionPrompt } from "./extension-prompt-parser";

function useRemainingSeconds(expiresAtMs: number | undefined): number | null {
	const [remaining, setRemaining] = useState<number | null>(() =>
		expiresAtMs
			? Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
			: null,
	);

	useEffect(() => {
		if (!expiresAtMs) {
			setRemaining(null);
			return;
		}
		const update = () => {
			setRemaining(Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)));
		};
		update();
		const id = window.setInterval(update, 1000);
		return () => window.clearInterval(id);
	}, [expiresAtMs]);

	return remaining;
}

export function ExtensionPromptCard({
	dialog,
	extensionUi,
	disabled = false,
}: {
	dialog: PendingExtensionDialog;
	extensionUi: WebExtensionUiStore;
	disabled?: boolean;
}) {
	const responding = useSignal(extensionUi.responding);
	const busy = responding.has(dialog.id) || disabled;
	const isTouch = useSignal(isTouchViewport);
	const remainingSeconds = useRemainingSeconds(dialog.expiresAtMs);
	const { request } = dialog;

	const parsed = useMemo(() => parseExtensionPrompt(request), [request]);

	const [textValue, setTextValue] = useState(
		request.method === "editor" || request.method === "input"
			? (request.prefill ?? "")
			: "",
	);
	const [selectedOption, setSelectedOption] = useState(
		request.method === "select" ? (request.options[0] ?? "") : "",
	);
	const [previewOptionIndex, setPreviewOptionIndex] = useState(
		parsed.previews[0]?.index ?? 0,
	);

	useEffect(() => {
		setTextValue(
			request.method === "editor" || request.method === "input"
				? (request.prefill ?? "")
				: "",
		);
		setSelectedOption(
			request.method === "select" ? (request.options[0] ?? "") : "",
		);
		setPreviewOptionIndex(parsed.previews[0]?.index ?? 0);
	}, [dialog.id, request, parsed.previews]);

	const handleCancel = () => {
		if (request.method === "confirm") {
			void extensionUi.respond(dialog, { confirmed: false });
		} else {
			void extensionUi.respond(dialog, { cancelled: true });
		}
	};

	const activePreview =
		parsed.previews.find((p) => p.index === previewOptionIndex) ??
		parsed.previews[0] ??
		null;

	return (
		<div className="pilo-panel-enter mb-2">
			<div
				role="dialog"
				aria-label={parsed.heading}
				className="pilo-menu-surface p-3.5 text-sm"
			>
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0 flex-1">
						{parsed.badge ? (
							<span className="mb-1 inline-block rounded-sm bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
								{parsed.badge}
							</span>
						) : null}
						<div className="text-sm font-semibold text-balance text-foreground">
							{parsed.heading}
						</div>
						{parsed.details ? (
							<p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-pretty text-muted-foreground">
								{parsed.details}
							</p>
						) : null}
						{request.message ? (
							<p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-pretty text-muted-foreground">
								{request.message}
							</p>
						) : null}
						{remainingSeconds !== null ? (
							<div className="mt-1.5 inline-flex items-center gap-1 text-2xs tabular-nums text-muted-foreground">
								<Clock className="size-3" />
								<span>
									{t("chat.extensionTimeoutSeconds", {
										seconds: remainingSeconds,
									})}
								</span>
							</div>
						) : null}
					</div>
					<button
						type="button"
						onClick={handleCancel}
						disabled={busy}
						aria-label={t("common.close")}
						className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-45 sm:size-7"
					>
						<X className="size-4" />
					</button>
				</div>

				{request.method === "confirm" ? (
					<div className="mt-3 flex justify-end gap-2">
						<Button
							variant="outline"
							size="sm"
							disabled={busy}
							onClick={() =>
								void extensionUi.respond(dialog, { confirmed: false })
							}
						>
							{t("common.cancel")}
						</Button>
						<Button
							variant="default"
							size="sm"
							disabled={busy}
							onClick={() =>
								void extensionUi.respond(dialog, { confirmed: true })
							}
						>
							{t("chat.confirm")}
						</Button>
					</div>
				) : null}

				{request.method === "select" ? (
					<div className="mt-3 space-y-3">
						<div
							className={
								parsed.previews.length > 0
									? "grid gap-2.5 sm:grid-cols-2"
									: undefined
							}
						>
							<div className="scrollbar-pro max-h-56 space-y-0.5 overflow-y-auto rounded-lg border border-border/70 p-1">
								{parsed.optionRows.map((row, index) => {
									const active = selectedOption === row.value;
									return (
										<button
											key={row.value}
											type="button"
											disabled={busy}
											onMouseEnter={() => setPreviewOptionIndex(index)}
											onFocus={() => setPreviewOptionIndex(index)}
											onClick={() => {
												setSelectedOption(row.value);
												setPreviewOptionIndex(index);
											}}
											className={`pilo-menu-item flex w-full cursor-pointer items-start justify-between gap-2 text-left text-sm transition-colors disabled:opacity-50 ${
												active
													? "bg-muted font-medium text-foreground"
													: "text-foreground/90 hover:bg-hover"
											}`}
										>
											<span className="min-w-0 flex-1">
												<span className="block [overflow-wrap:anywhere]">
													{row.label}
												</span>
												{row.description ? (
													<span className="mt-0.5 block text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
														{row.description}
													</span>
												) : null}
											</span>
											{active ? (
												<Check className="mt-0.5 size-4 shrink-0 text-primary" />
											) : null}
										</button>
									);
								})}
							</div>
							{activePreview ? (
								<div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-code-border bg-code text-code-foreground">
									<div className="truncate border-b border-code-border/70 px-2.5 py-1 text-2xs text-muted-foreground">
										{activePreview.label}
									</div>
									<pre className="scrollbar-pro max-h-48 flex-1 overflow-auto p-2.5 font-mono text-[length:var(--pilo-code-font-size)] leading-snug">
										<code>{activePreview.text}</code>
									</pre>
								</div>
							) : null}
						</div>
						<div className="flex justify-end gap-2">
							<Button
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={handleCancel}
							>
								{t("common.cancel")}
							</Button>
							<Button
								variant="default"
								size="sm"
								disabled={busy || !selectedOption}
								onClick={() =>
									void extensionUi.respond(dialog, {
										value: selectedOption,
									})
								}
							>
								{t("common.confirm")}
							</Button>
						</div>
					</div>
				) : null}

				{request.method === "input" ? (
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (busy) return;
							void extensionUi.respond(dialog, { value: textValue });
						}}
						className="mt-3 space-y-3"
					>
						<input
							type="text"
							data-mobile-search-input=""
							value={textValue}
							disabled={busy}
							onChange={(e) => setTextValue(e.target.value)}
							placeholder={request.placeholder ?? undefined}
							autoFocus={!isTouch}
							className="h-(--pilo-ui-field-height) w-full rounded-md border border-input-border bg-input-field px-3 text-sm text-foreground focus:border-ring focus:outline-none disabled:opacity-50"
						/>
						<div className="flex justify-end gap-2">
							<Button
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={handleCancel}
							>
								{t("common.cancel")}
							</Button>
							<Button type="submit" variant="default" size="sm" disabled={busy}>
								{t("common.confirm")}
							</Button>
						</div>
					</form>
				) : null}

				{request.method === "editor" ? (
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (busy) return;
							void extensionUi.respond(dialog, { value: textValue });
						}}
						className="mt-3 space-y-3"
					>
						<textarea
							rows={5}
							data-chat-composer-input=""
							value={textValue}
							disabled={busy}
							onChange={(e) => setTextValue(e.target.value)}
							autoFocus={!isTouch}
							className="scrollbar-pro w-full rounded-md border border-input-border bg-input-field p-2.5 font-mono text-xs text-foreground focus:border-ring focus:outline-none disabled:opacity-50"
						/>
						<div className="flex justify-end gap-2">
							<Button
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={handleCancel}
							>
								{t("common.cancel")}
							</Button>
							<Button type="submit" variant="default" size="sm" disabled={busy}>
								{t("common.save")}
							</Button>
						</div>
					</form>
				) : null}
			</div>
		</div>
	);
}

import {
	Check,
	ChevronDown,
	CornerDownRight,
	ListPlus,
	Zap,
} from "lucide-react";
import { useState } from "react";

import { t } from "../../../app/shell/i18n";
import { Popover, PopoverContent, PopoverTrigger } from "../ui";
import type { WebSendMode } from "./web-composer-controller";

export interface SendModePickerProps {
	sendMode: WebSendMode;
	onChange: (mode: WebSendMode) => void;
	disabled: boolean;
}

export function SendModePicker({
	sendMode,
	onChange,
	disabled,
}: SendModePickerProps) {
	const [open, setOpen] = useState(false);
	const ActiveIcon =
		sendMode === "send_now"
			? Zap
			: sendMode === "steer"
				? CornerDownRight
				: ListPlus;

	const options: readonly {
		mode: WebSendMode;
		icon: typeof CornerDownRight;
		label: string;
		detail: string;
		destructive?: boolean;
	}[] = [
		{
			mode: "steer",
			icon: CornerDownRight,
			label: t("chat.sendModeSteer"),
			detail: t("chat.sendModeSteerDetail"),
		},
		{
			mode: "follow_up",
			icon: ListPlus,
			label: t("chat.sendModeFollowUp"),
			detail: t("chat.sendModeFollowUpDetail"),
		},
		{
			mode: "send_now",
			icon: Zap,
			label: t("chat.sendModeNow"),
			detail: t("chat.sendModeNowDetail"),
			destructive: true,
		},
	];

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					disabled={disabled}
					onPointerDown={(e) => e.preventDefault()}
					aria-label={t("chat.sendMode")}
					title={t("chat.sendMode")}
					className={`inline-flex h-(--pilo-ui-composer-control-size) min-w-10 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-(--pilo-mobile-radius-md) px-2 transition-[background-color,transform] duration-[var(--dur-1)] hover:bg-hover active:scale-[0.95] active:bg-hover disabled:pointer-events-none disabled:opacity-45 ${
						sendMode === "send_now" ? "text-destructive" : "text-foreground"
					}`}
				>
					<ActiveIcon className="size-3.5" />
					<ChevronDown
						className={`pilo-chevron-motion size-3 text-muted-foreground ${
							open ? "rotate-180" : ""
						}`}
					/>
				</button>
			</PopoverTrigger>
			<PopoverContent
				side="top"
				align="end"
				sideOffset={8}
				onOpenAutoFocus={(e) => e.preventDefault()}
				className="w-60 max-w-[calc(100vw-1rem)] text-sm"
			>
				<div className="px-2.5 pt-1.5 pb-1 text-2xs font-semibold tracking-[0.06em] uppercase text-muted-foreground">
					{t("chat.sendMode")}
				</div>
				<div className="space-y-0.5">
					{options.map((opt) => {
						const Icon = opt.icon;
						const active = sendMode === opt.mode;
						return (
							<div key={opt.mode}>
								{opt.destructive ? (
									<div className="pilo-menu-separator" />
								) : null}
								<button
									type="button"
									onClick={() => {
										onChange(opt.mode);
										setOpen(false);
									}}
									className={`pilo-menu-item flex w-full cursor-pointer items-center text-left transition-colors ${
										active
											? "bg-muted/70 text-foreground"
											: opt.destructive
												? "text-destructive hover:bg-destructive/10 active:bg-destructive/10"
												: "text-foreground hover:bg-hover active:bg-hover"
									}`}
								>
									<Icon
										className={`size-4 shrink-0 ${
											opt.destructive
												? "text-destructive"
												: active
													? "text-foreground"
													: "text-muted-foreground"
										}`}
									/>
									<span className="min-w-0 flex-1">
										<span
											className={`block text-sm leading-tight ${
												active ? "font-semibold" : "font-medium"
											} ${opt.destructive ? "text-destructive" : ""}`}
										>
											{opt.label}
										</span>
										<span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
											{opt.detail}
										</span>
									</span>
									{active ? (
										<Check className="size-4 shrink-0 text-primary" />
									) : null}
								</button>
							</div>
						);
					})}
				</div>
			</PopoverContent>
		</Popover>
	);
}

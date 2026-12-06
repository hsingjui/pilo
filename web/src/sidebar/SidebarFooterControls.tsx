import type { WebFontScalePreset } from "@shared/web-font-scale";
import { Archive, Check, Monitor, Moon, Sun, Type } from "lucide-react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import {
	colorSchemePreference,
	fontScale,
	setColorSchemePreference,
	setWebFontScale,
	type ColorSchemePreference,
} from "../remote/theme";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui";
import type { SidebarRowClasses } from "./SidebarSessionRow";

const FONT_SCALE_OPTIONS: readonly {
	value: WebFontScalePreset;
	labelKey:
		| "settings.textSizeSmall"
		| "settings.textSizeDefault"
		| "settings.textSizeLarge";
}[] = [
	{ value: "small", labelKey: "settings.textSizeSmall" },
	{ value: "default", labelKey: "settings.textSizeDefault" },
	{ value: "large", labelKey: "settings.textSizeLarge" },
];

const COLOR_SCHEME_OPTIONS: readonly {
	value: ColorSchemePreference;
	labelKey: "settings.system" | "settings.light" | "settings.dark";
	icon: typeof Monitor;
}[] = [
	{ value: "system", labelKey: "settings.system", icon: Monitor },
	{ value: "light", labelKey: "settings.light", icon: Sun },
	{ value: "dark", labelKey: "settings.dark", icon: Moon },
];

export interface SidebarFooterControlsProps {
	isDesktop: boolean;
	archiveActive: boolean;
	classes: SidebarRowClasses;
	onToggleArchive: () => void;
}

export function SidebarFooterControls({
	isDesktop,
	archiveActive,
	classes,
	onToggleArchive,
}: SidebarFooterControlsProps) {
	const scheme = useSignal(colorSchemePreference);
	const scale = useSignal(fontScale);
	const SchemeIcon =
		scheme === "dark" ? Moon : scheme === "light" ? Sun : Monitor;
	const { rowActionClass, menuTriggerClass } = classes;

	return (
		<div
			className={`mx-3 flex shrink-0 items-center justify-between gap-1 border-t border-sidebar-border/60 px-2 ${
				isDesktop ? "min-h-11 py-1.5" : "min-h-14 pt-1"
			}`}
		>
			{/* Archived sessions entry (mirrors desktop sidebar footer left slot) */}
			<button
				type="button"
				onClick={onToggleArchive}
				aria-label={t("sidebar.archived")}
				aria-pressed={archiveActive}
				title={t("sidebar.archived")}
				className={`${rowActionClass} ${
					archiveActive ? "bg-sidebar-hover text-sidebar-foreground" : ""
				}`}
			>
				<Archive className="size-4" />
			</button>

			<div className="flex shrink-0 items-center gap-1">
				{/* Font scale menu */}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							aria-label={t("settings.textSize")}
							title={t("settings.textSize")}
							className={menuTriggerClass}
						>
							<Type className="size-4" />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						side="top"
						align="end"
						sideOffset={6}
						className="w-40"
					>
						{FONT_SCALE_OPTIONS.map((option) => (
							<DropdownMenuItem
								key={option.value}
								onSelect={() => setWebFontScale(option.value)}
								className="justify-between"
							>
								<span>{t(option.labelKey)}</span>
								{scale === option.value ? (
									<Check className="size-3.5 text-primary" />
								) : null}
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>

				{/* Color scheme menu (System / Light / Dark; theme family follows desktop Host) */}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							aria-label={t("settings.theme")}
							title={t("settings.theme")}
							className={menuTriggerClass}
						>
							<SchemeIcon className="size-4" />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						side="top"
						align="end"
						sideOffset={6}
						className="w-44"
					>
						{COLOR_SCHEME_OPTIONS.map((option) => {
							const Icon = option.icon;
							return (
								<DropdownMenuItem
									key={option.value}
									onSelect={() => setColorSchemePreference(option.value)}
									className="justify-between"
								>
									<span className="flex items-center gap-2">
										<Icon className="size-3.5 text-muted-foreground" />
										<span>{t(option.labelKey)}</span>
									</span>
									{scheme === option.value ? (
										<Check className="size-3.5 text-primary" />
									) : null}
								</DropdownMenuItem>
							);
						})}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
}

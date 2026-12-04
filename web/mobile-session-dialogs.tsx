import { type Accessor, Text, token, View } from "nsh";

import { webInputFontSize } from "@shared/web-font-scale";

import { deleteSessionWithToast } from "../app/shell/delete-session";
import { t } from "../app/shell/i18n";
import type { AppToasts } from "../app/shell/app-toasts";
import type { AppStore } from "../app/state/app-store";
import { Button } from "../app/ui/button";
import { Dialog } from "../app/ui/dialog";
import { DialogDescription } from "../app/ui/dialog-description";
import { DialogTitle } from "../app/ui/dialog-title";
import { Input } from "../app/ui/input";

export function MobileRenameSessionDialog(props: {
	renameValue: Accessor<string>;
	renaming: Accessor<boolean>;
	onChangeValue: (value: string) => void;
	onSubmit: () => void;
	onClose: () => void;
}) {
	return (
		<Dialog
			open
			accessibilityLabel={t("chat.renameDialogTitle")}
			closeOnEscape={!props.renaming()}
			onOpenChange={({ open }) => {
				if (!open && !props.renaming()) props.onClose();
			}}
		>
			<DialogTitle>{() => t("chat.renameDialogTitle")}</DialogTitle>
			<DialogDescription>
				{() => t("chat.renameDialogDescription")}
			</DialogDescription>
			<Input
				testID="mobile-rename-input"
				autoFocus
				value={props.renameValue()}
				placeholder={t("sidebar.renamePlaceholder")}
				disabled={props.renaming()}
				style={{
					fontSize: webInputFontSize(token("pilo-ui-text-sm")),
				}}
				onChange={({ value }) => props.onChangeValue(value)}
				onSubmit={props.onSubmit}
			/>
			<View class="flex-row justify-end gap-2">
				<Button
					variant="ghost"
					class="min-h-11"
					disabled={props.renaming()}
					onPress={props.onClose}
				>
					<Text>{() => t("chat.renameDialogCancel")}</Text>
				</Button>
				<Button
					testID="mobile-rename-confirm"
					class="min-h-11"
					disabled={props.renaming() || !props.renameValue().trim()}
					onPress={props.onSubmit}
				>
					<Text>{() => t("chat.renameDialogConfirm")}</Text>
				</Button>
			</View>
		</Dialog>
	);
}

export function MobileDeleteSessionDialog(props: {
	store: AppStore;
	toasts: AppToasts;
	projectId: string;
	sessionPath: string;
	headerTitle: Accessor<string>;
	running: Accessor<boolean>;
	onClose: () => void;
}) {
	return (
		<Dialog
			open
			accessibilityLabel={t("chat.deleteSession")}
			onOpenChange={({ open }) => {
				if (!open) props.onClose();
			}}
		>
			<DialogTitle>{() => t("chat.deleteSession")}</DialogTitle>
			<DialogDescription>{props.headerTitle}</DialogDescription>
			<View class="flex-row justify-end gap-2">
				<Button variant="ghost" class="min-h-11" onPress={props.onClose}>
					<Text>{() => t("common.cancel")}</Text>
				</Button>
				<Button
					testID="mobile-header-delete-confirm"
					variant="destructive"
					class="min-h-11"
					onPress={() => {
						props.onClose();
						void deleteSessionWithToast(
							props.store,
							props.toasts,
							props.projectId,
							props.sessionPath,
						);
					}}
				>
					<Text>
						{() =>
							props.running()
								? t("sidebar.deleteRunningConfirm")
								: t("common.delete")
						}
					</Text>
				</Button>
			</View>
		</Dialog>
	);
}

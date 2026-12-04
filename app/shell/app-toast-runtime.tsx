import { computed, Overlay, safeArea, Text, token, windowSize } from "nsh";

import { resolveToastOverlayLayout } from "@shared/mobile-viewport";

import { Button } from "../ui/button";
import { Toast } from "../ui/toast";
import { ToastManager, ToastStack } from "../ui/toast-stack";
import type { AppToast, AppToastStackProps } from "./app-toasts";
import { t } from "./i18n";

export { ToastManager };

export function AppToastOverlay(props: AppToastStackProps) {
	const { toasts } = props;
	const layout = computed(
		() => {
			const size = windowSize();
			const insets = safeArea();
			const topInset =
				typeof props.topInset === "function"
					? props.topInset()
					: (props.topInset ?? insets.top);
			return resolveToastOverlayLayout({
				viewportWidth: size.width,
				safeAreaTop: topInset,
				safeAreaLeft: insets.left,
				safeAreaRight: insets.right,
				touch: Boolean(props.touch),
			});
		},
		{
			equals: (previous, next) =>
				previous.top === next.top &&
				previous.left === next.left &&
				previous.width === next.width,
		},
	);
	return (
		<Overlay
			testID="app-toast-overlay"
			style={{
				top: layout().top,
				left: layout().left,
				width: layout().width,
				zIndex: token("z-toast"),
			}}
		>
			<ToastStack
				class="w-full"
				onExpandedChange={({ expanded }) => toasts.setExpanded(expanded)}
				onCancel={() => {
					const newest = toasts.entries().at(-1);
					if (newest) toasts.dismiss(newest.id);
				}}
			>
				<Each of={toasts.entries()} key={(entry) => entry.id}>
					{(entry) => {
						const toast = entry().value as Omit<AppToast, "action"> & {
							actionLabel?: string;
						};
						return (
							<Toast
								testID={`app-toast-${entry().id}`}
								touch={props.touch}
								transitionStatus={entry().status}
								variant={toast.variant}
								description={toasts.descriptionFor(
									entry().id,
									toast.description,
								)}
								action={
									toast.actionLabel && (
										<Button
											testID={`app-toast-action-${entry().id}`}
											class={
												props.touch
													? "shrink-0 min-h-10 rounded-(--pilo-mobile-radius-lg) px-3.5"
													: "shrink-0 h-7 rounded-(--pilo-radius-lg) px-2.5"
											}
											size="sm"
											variant="default"
											disabled={entry().status === "ending"}
											accessibilityLabel={toast.actionLabel}
											onPress={() => toasts.performAction(entry().id)}
										>
											<Text class="font-sans font-medium text-xs text-(length:--pilo-ui-text-xs)">
												{toast.actionLabel}
											</Text>
										</Button>
									)
								}
								accessibilityLabel={toast.title}
								closeLabel={t("common.close")}
								onDismissRequest={() => toasts.dismiss(entry().id)}
							>
								<Text class="font-sans font-medium text-sm text-(length:--pilo-ui-text-sm) leading-snug text-popover-foreground">
									{toast.title}
								</Text>
							</Toast>
						);
					}}
				</Each>
			</ToastStack>
		</Overlay>
	);
}

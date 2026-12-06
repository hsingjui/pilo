import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Button } from "./button";

export function LoadErrorNotice({
	className = "",
	onClose,
}: {
	className?: string;
	onClose?: () => void;
}) {
	const message = useSignal(() => t("common.loadFailed"));
	const reload = useSignal(() => t("app.reload"));
	const close = useSignal(() => t("common.close"));

	return (
		<div className={`flex flex-wrap items-center gap-2 text-sm ${className}`}>
			<p role="alert">{message}</p>
			<Button variant="secondary" onClick={() => window.location.reload()}>
				{reload}
			</Button>
			{onClose ? (
				<Button variant="ghost" onClick={onClose}>
					{close}
				</Button>
			) : null}
		</div>
	);
}

import { useState, type FormEvent } from "react";
import { t } from "../../../app/shell/i18n";

export interface RemoteAuthRequiredViewProps {
	expired: boolean;
	onSubmitToken: (token: string) => void;
	onOpenPairing: () => void;
}

export function RemoteAuthRequiredView({
	expired,
	onSubmitToken,
	onOpenPairing,
}: RemoteAuthRequiredViewProps) {
	const [tokenInput, setTokenInput] = useState("");
	const [error, setError] = useState<string | null>(null);

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		const trimmed = tokenInput.trim();
		if (!trimmed) {
			setError(t("settings.remoteManualTokenPlaceholder"));
			return;
		}
		setError(null);
		onSubmitToken(trimmed);
	};

	return (
		<main className="flex min-h-[100dvh] items-center justify-center bg-background p-4 text-foreground">
			<section className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-md">
				<div className="mb-1 flex items-center gap-2">
					<span className="inline-flex h-2.5 w-2.5 rounded-full bg-status-warning" />
					<span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
						Pilo Remote
					</span>
				</div>
				<h1 className="text-lg font-semibold tracking-tight text-card-foreground">
					{expired ? t("settings.remoteManualTokenInvalid") : "Pilo Remote"}
				</h1>
				<p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
					{t("settings.remotePairRequired")}
				</p>

				<form onSubmit={handleSubmit} className="mt-5 space-y-3">
					<label className="block">
						<span className="mb-1.5 block text-xs font-medium text-foreground">
							{t("settings.remoteManualTokenToggle")}
						</span>
						<input
							type="password"
							value={tokenInput}
							onChange={(e) => {
								setTokenInput(e.target.value);
								if (error) setError(null);
							}}
							placeholder={t("settings.remoteManualTokenPlaceholder")}
							autoComplete="off"
							className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
						/>
					</label>

					{error ? (
						<p className="text-xs text-destructive" role="alert">
							{error}
						</p>
					) : null}

					<div className="flex flex-col gap-2 pt-1 sm:flex-row">
						<button
							type="submit"
							className="h-10 flex-1 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 transition-opacity"
						>
							{t("common.confirm")}
						</button>
						<button
							type="button"
							onClick={onOpenPairing}
							className="h-10 rounded-lg border border-border bg-secondary px-4 text-sm font-medium text-secondary-foreground hover:bg-hover transition-colors"
						>
							{t("settings.remotePairing")}
						</button>
					</div>
				</form>
			</section>
		</main>
	);
}

import { ChevronDown } from "lucide-react";
import { useState, type FormEvent } from "react";

import { t } from "../../../app/shell/i18n";
import { Button } from "../ui/button";
import { Collapsible } from "../ui/collapsible";
import { PiLogo } from "../ui/pi-logo";

export interface RemoteAuthRequiredViewProps {
	expired: boolean;
	authError?: string | null;
	submitting?: boolean;
	onSubmitToken: (token: string) => void;
	onOpenPairing: () => void;
}

export function RemoteAuthRequiredView({
	expired,
	authError = null,
	submitting = false,
	onSubmitToken,
	onOpenPairing,
}: RemoteAuthRequiredViewProps) {
	const [tokenInput, setTokenInput] = useState("");
	const [showManual, setShowManual] = useState(expired || Boolean(authError));
	const [localError, setLocalError] = useState<string | null>(null);
	const [shakeCount, setShakeCount] = useState(0);

	const visibleError = localError ?? authError;

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		if (submitting) return;
		const trimmed = tokenInput.trim();
		if (!trimmed) {
			setLocalError(t("settings.remoteManualTokenPlaceholder"));
			setShakeCount((n) => n + 1);
			return;
		}
		setLocalError(null);
		onSubmitToken(trimmed);
	};

	return (
		<main
			className="flex min-h-dvh flex-col overflow-y-auto bg-background text-foreground"
			style={{
				paddingTop: "max(1.5rem, calc(env(safe-area-inset-top, 0px) + 1rem))",
				paddingBottom:
					"max(1.5rem, calc(env(safe-area-inset-bottom, 0px) + 1rem))",
				paddingLeft: "max(1rem, calc(env(safe-area-inset-left, 0px) + 1rem))",
				paddingRight: "max(1rem, calc(env(safe-area-inset-right, 0px) + 1rem))",
			}}
		>
			<section className="pilo-hero-enter mx-auto my-auto w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-xs">
				<div className="flex flex-col items-center text-center">
					<PiLogo className="size-12 text-foreground" />
					<h1 className="mt-4 font-display text-xl font-semibold tracking-tight text-foreground">
						{expired ? t("settings.remoteAuthorizationExpired") : "Pilo"}
					</h1>
					<p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
						{t("settings.remotePairRequired")}
					</p>
				</div>

				<div className="mt-5 flex flex-col gap-2">
					<Button variant="default" className="w-full" onClick={onOpenPairing}>
						{t("settings.remotePairing")}
					</Button>

					<button
						type="button"
						aria-expanded={showManual}
						onClick={() => setShowManual((v) => !v)}
						className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						<span>{t("settings.remoteManualTokenToggle")}</span>
						<ChevronDown
							className={`pilo-chevron-motion size-3.5 ${
								showManual ? "rotate-180" : ""
							}`}
						/>
					</button>
				</div>

				<Collapsible open={showManual} unmountOnClose={false}>
					<form
						onSubmit={handleSubmit}
						className="mt-3 space-y-3 border-t border-border/70 pt-3"
					>
						<div
							key={shakeCount}
							className={shakeCount > 0 ? "pilo-error-shake" : ""}
						>
							<input
								type="password"
								data-mobile-search-input=""
								value={tokenInput}
								disabled={submitting}
								onChange={(e) => {
									setTokenInput(e.target.value);
									if (localError) setLocalError(null);
								}}
								placeholder={t("settings.remoteManualTokenPlaceholder")}
								autoComplete="off"
								className="h-(--pilo-ui-field-height) w-full rounded-md border border-input-border bg-input-field px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none disabled:opacity-60"
							/>
						</div>

						{visibleError ? (
							<p className="text-xs text-destructive" role="alert">
								{visibleError}
							</p>
						) : null}

						<Button
							type="submit"
							variant="secondary"
							className="w-full"
							disabled={submitting}
						>
							{submitting ? t("common.loading") : t("common.confirm")}
						</Button>
					</form>
				</Collapsible>
			</section>
		</main>
	);
}

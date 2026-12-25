import { AlertCircle } from "lucide-react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { PiLogo } from "../ui/pi-logo";

export interface RemoteAuthRequiredViewProps {
	expired: boolean;
}

const SAFE_AREA_PADDING =
	"pt-[max(1.5rem,calc(env(safe-area-inset-top)+1rem))] pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1rem))] pl-[max(1rem,calc(env(safe-area-inset-left)+1rem))] pr-[max(1rem,calc(env(safe-area-inset-right)+1rem))]";

export function RemoteAuthRequiredView({
	expired,
}: RemoteAuthRequiredViewProps) {
	const copy = useSignal(() => ({
		title: t("settings.remoteAuthTitle"),
		expiredTitle: t("settings.remoteAuthExpiredTitle"),
		subtitle: t("settings.remoteAuthSubtitle"),
		expiredSubtitle: t("settings.remoteAuthExpiredSubtitle"),
		steps: [
			t("settings.remoteAuthStepOpenDesktop"),
			t("settings.remoteAuthStepScanOrOpen"),
		],
	}));

	const title = expired ? copy.expiredTitle : copy.title;
	const subtitle = expired ? copy.expiredSubtitle : copy.subtitle;

	return (
		<main
			data-testid="remote-auth-required-view"
			className={`flex min-h-dvh flex-col overflow-y-auto bg-background text-foreground ${SAFE_AREA_PADDING}`}
		>
			<section className="pilo-hero-enter mx-auto my-auto w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-7">
				<div className="flex flex-col items-center text-center">
					<div className="relative flex size-14 items-center justify-center rounded-2xl border border-border/70 bg-muted/40">
						<PiLogo colorized className="size-9" />
						{expired ? (
							<span
								aria-hidden="true"
								className="absolute -right-1.5 -bottom-1.5 flex size-6 items-center justify-center rounded-full border-2 border-card bg-status-warning text-background"
							>
								<AlertCircle className="size-3.5" />
							</span>
						) : null}
					</div>

					<h1 className="mt-4 font-display text-xl font-semibold tracking-tight text-balance text-foreground">
						{title}
					</h1>
					<p className="mt-2 text-sm leading-relaxed text-pretty text-muted-foreground">
						{subtitle}
					</p>
				</div>

				<ol className="mt-6 space-y-3 rounded-xl border border-border/70 bg-muted/35 p-4 text-left">
					{copy.steps.map((step, index) => (
						<li key={step} className="flex items-start gap-3">
							<span
								aria-hidden="true"
								className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-card text-xs font-medium text-muted-foreground"
							>
								{index + 1}
							</span>
							<span className="text-sm leading-relaxed text-foreground">
								{step}
							</span>
						</li>
					))}
				</ol>
			</section>
		</main>
	);
}

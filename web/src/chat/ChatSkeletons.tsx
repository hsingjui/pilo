import { PiLogo } from "../ui/pi-logo";
import { Skeleton } from "../ui/skeleton";

interface HistoryTurnShape {
	user: string;
	/** Collapsed tool/thinking activity disclosure row that often precedes assistant prose. */
	activity?: string;
	lines: readonly string[];
}

// Oldest first, in fixed uneven widths, so the newest turn rests at the bottom
// where the chat's latest messages land (matching `app/chat/chat-history-skeleton.tsx`).
const HISTORY_TURNS: readonly HistoryTurnShape[] = [
	{
		user: "w-[46%] sm:w-[36%]",
		lines: ["w-[86%]", "w-[62%]"],
	},
	{
		user: "w-[38%] sm:w-[30%]",
		activity: "w-[34%] sm:w-[26%]",
		lines: ["w-[90%]", "w-[74%]", "w-[52%]"],
	},
	{
		user: "w-[56%] sm:w-[44%]",
		lines: ["w-[80%]", "w-[92%]", "w-[66%]", "w-[38%]"],
	},
	{
		user: "w-[42%] sm:w-[34%]",
		activity: "w-[40%] sm:w-[30%]",
		lines: ["w-[82%]", "w-[68%]", "w-[48%]"],
	},
	{
		user: "w-[50%] sm:w-[41%]",
		lines: ["w-[72%]", "w-[88%]", "w-[58%]"],
	},
	{
		user: "w-[35%] sm:w-[29%]",
		activity: "w-[30%] sm:w-[24%]",
		lines: ["w-[90%]", "w-[64%]", "w-[40%]"],
	},
];

/**
 * Startup loading hero aligned 1:1 with `EmptyHero` in `ChatConversationView`
 * and `SessionLanding loading` in `app/shell/landing.tsx`.
 */
export function EmptyHeroSkeleton({
	titlePlaceholder = "今天要做点什么？",
}: {
	titlePlaceholder?: string;
}) {
	return (
		<div
			aria-hidden="true"
			data-testid="empty-hero-loading"
			className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
		>
			<PiLogo className="size-16 text-skeleton-line-strong" />
			<div className="relative max-w-full">
				<span className="invisible block font-display text-2xl font-semibold tracking-tight select-none sm:text-3xl">
					{titlePlaceholder}
				</span>
				<Skeleton className="absolute inset-x-0 inset-y-1 rounded-lg" />
			</div>
			{/* Project picker outline: project name, environment label, and chevron */}
			<div className="inline-flex min-h-11 items-center justify-center gap-1.5 px-3">
				<Skeleton className="h-3.5 w-20" />
				<Skeleton className="h-3 w-12" />
				<Skeleton className="size-3.5" />
			</div>
		</div>
	);
}

/**
 * Conversation history loading skeleton anchored to the bottom of the viewport
 * with a top fade mask, matching `UserMessageRow` and `AssistantMessageRow` geometry.
 */
export function ChatHistorySkeleton({
	isDesktop = false,
	label,
}: {
	isDesktop?: boolean;
	label?: string;
}) {
	return (
		<div
			role="status"
			aria-live="polite"
			aria-busy="true"
			data-testid="chat-history-loading"
			className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-3 pt-4 pb-8 [mask-image:linear-gradient(to_bottom,transparent,black_3rem)] sm:px-4 sm:pt-6 sm:pb-10"
		>
			{label ? <span className="sr-only">{label}</span> : null}
			<div className="mx-auto w-full max-w-[var(--conversation-max-width)] shrink-0">
				{HISTORY_TURNS.map((turn) => (
					<div key={turn.user}>
						<div className="flex justify-end py-3">
							<Skeleton strong className={`h-11 rounded-bubble ${turn.user}`} />
						</div>
						<div className="py-3">
							{turn.activity ? (
								<div className="mb-1.5 flex h-7 items-center gap-2">
									<Skeleton className="size-3.5 shrink-0 rounded-sm" />
									<Skeleton className={`h-2.5 ${turn.activity}`} />
								</div>
							) : null}
							<div className="grid gap-2.5 py-1">
								{turn.lines.map((width) => (
									<Skeleton key={width} className={`h-3 ${width}`} />
								))}
							</div>
							{/* Reserve assistant footer height so the newest turn lands cleanly above the composer. */}
							<div className={isDesktop ? "h-6" : "mt-0.5 h-11"} />
						</div>
					</div>
				))}
			</div>
		</div>
	);
}

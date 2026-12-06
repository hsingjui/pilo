import { Skeleton } from "../ui/skeleton";
import {
	COMPOSER_DOCK_CLASS,
	COMPOSER_DOCK_INNER_CLASS,
	COMPOSER_DOCK_STYLE,
	COMPOSER_SURFACE_BASE_CLASS,
} from "../workspace/layout-classes";

const MODEL_ROW_SHAPES: readonly { title: string; subtitle: string }[] = [
	{ title: "w-36", subtitle: "w-20" },
	{ title: "w-44", subtitle: "w-24" },
	{ title: "w-32", subtitle: "w-16" },
	{ title: "w-40", subtitle: "w-20" },
];

/**
 * Startup loading skeleton aligned 1:1 with `WorkspaceComposer` geometry
 * across desktop and mobile viewports (mirroring `ChatComposerSkeleton` / `MobileComposerSkeleton`).
 */
export function WorkspaceComposerSkeleton({
	showModel = true,
	scrollbarGutterWidth = 0,
}: {
	showModel?: boolean;
	scrollbarGutterWidth?: number;
}) {
	return (
		<div
			aria-hidden="true"
			data-testid="composer-loading-skeleton"
			className={COMPOSER_DOCK_CLASS}
			style={{
				...COMPOSER_DOCK_STYLE,
				paddingRight:
					scrollbarGutterWidth > 0 ? scrollbarGutterWidth : undefined,
			}}
		>
			<div className={COMPOSER_DOCK_INNER_CLASS}>
				<div className="relative mx-auto w-full max-w-[var(--conversation-max-width)]">
					<div
						className={`${COMPOSER_SURFACE_BASE_CLASS} pilo-composer-surface pilo-composer-layout`}
					>
						{/* Textarea outline */}
						<div className="flex min-h-12 items-start px-1 pt-2 pb-1">
							<Skeleton className="h-2.5 w-[42%] rounded-full" />
						</div>

						{/* Bottom toolbar outline: + button, model · thinking trigger, enhance button, primary send circle */}
						<div className="-ml-1 flex min-w-0 items-center gap-1 pt-0.5">
							<div className="flex min-w-0 flex-1 items-center gap-0.5">
								<div className="inline-flex size-(--pilo-ui-composer-control-size) shrink-0 items-center justify-center">
									<Skeleton className="size-4" />
								</div>
								{showModel ? (
									<div className="-ml-1 inline-flex h-(--pilo-ui-composer-control-size) min-w-0 shrink items-center gap-1 px-0 lg:ml-0 lg:px-2">
										<Skeleton className="size-4 shrink-0" />
										<Skeleton className="h-2.5 w-20 min-w-0 shrink rounded-full" />
										<Skeleton className="h-2.5 w-8 shrink-0 rounded-full" />
									</div>
								) : null}
								<div className="inline-flex h-(--pilo-ui-composer-control-size) min-w-10 shrink-0 items-center justify-center px-1.5 lg:min-w-7">
									<Skeleton className="size-4 rounded-full" />
								</div>
							</div>

							<div className="ml-auto flex shrink-0 items-center gap-0.5">
								<div className="inline-flex size-(--pilo-ui-composer-control-size) shrink-0 items-center justify-center">
									<Skeleton className="size-4" />
								</div>
								<div className="inline-flex size-11 shrink-0 items-center justify-center lg:size-7">
									<Skeleton strong className="size-8 rounded-full lg:size-7" />
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

/**
 * Model picker list loading skeleton aligned with `ComposerRunConfig` two-line model rows.
 */
export function ModelListSkeleton({
	touchLayout,
	label,
}: {
	touchLayout: boolean;
	label?: string;
}) {
	return (
		<div
			role="status"
			aria-live="polite"
			aria-busy="true"
			data-testid="model-list-loading"
			className="flex flex-col gap-0.5"
		>
			{label ? <span className="sr-only">{label}</span> : null}
			{MODEL_ROW_SHAPES.map((row) => (
				<div
					key={`${row.title}:${row.subtitle}`}
					className={`flex items-center gap-2 rounded-(--pilo-sheet-item-radius) ${
						touchLayout ? "min-h-12 px-3 py-2" : "min-h-10 px-2.5 py-1.5"
					}`}
				>
					<div className="min-w-0 flex-1">
						<Skeleton className={`h-3.5 ${row.title}`} />
						<Skeleton className={`mt-1.5 h-2.5 ${row.subtitle}`} />
					</div>
				</div>
			))}
		</div>
	);
}

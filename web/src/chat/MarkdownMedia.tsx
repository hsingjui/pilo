import { bytesToBase64 } from "@shared/base64";
import { resolveMarkdownImageSource } from "@shared/chat/chat-markdown-images";
import { resolveChatFileLink } from "@shared/chat/chat-markdown-links";
import {
	MAX_CHAT_IMAGE_BYTES,
	resolveChatImageMimeType,
} from "@shared/chat/chat-submission";
import { fileBasename } from "@shared/chat/chat-tool-result";
import { FileText, ImageOff, RefreshCw } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";

import { t } from "../../../app/shell/i18n";
import {
	type MarkdownImagePreview,
	MarkdownMediaContext,
} from "./markdown-context";

type ProjectImageState =
	| { type: "loading" }
	| { type: "ready"; url: string; size: number }
	| { type: "error" };

const projectImageMemoryCache = new Map<
	string,
	{ url: string; size: number }
>();
const MAX_CACHED_IMAGES = 64;

function cacheProjectImage(key: string, entry: { url: string; size: number }) {
	if (projectImageMemoryCache.size >= MAX_CACHED_IMAGES) {
		const oldest = projectImageMemoryCache.keys().next().value;
		if (oldest !== undefined) projectImageMemoryCache.delete(oldest);
	}
	projectImageMemoryCache.set(key, entry);
}

export function MarkdownFileLinkButton({
	rawUrl,
	inlineCode,
	standalone,
	children,
}: {
	rawUrl: string;
	inlineCode: boolean;
	standalone: boolean;
	children: ReactNode;
}) {
	const media = useContext(MarkdownMediaContext);
	const resolved = useMemo(
		() => resolveChatFileLink(rawUrl, media.projectPath ?? undefined),
		[rawUrl, media.projectPath],
	);
	const interactive = Boolean(resolved && media.onFileLink);

	const handleClick = useCallback(() => {
		if (!resolved || !media.onFileLink) return;
		media.onFileLink(resolved);
	}, [resolved, media]);

	if (standalone) {
		return (
			<button
				type="button"
				data-pilo-file-url={rawUrl}
				data-pilo-file-layout="standalone"
				data-chat-search-reference=""
				title={rawUrl}
				disabled={!interactive}
				onClick={handleClick}
				className={`my-1 inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-border/80 bg-muted/40 px-3 py-1.5 text-left text-sm text-foreground transition-colors sm:min-h-8 ${
					interactive
						? "cursor-pointer hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						: "cursor-default opacity-80"
				}`}
			>
				<FileText className="size-4 shrink-0 text-muted-foreground" />
				<span className="min-w-0 truncate">{children}</span>
			</button>
		);
	}

	if (inlineCode) {
		return (
			<button
				type="button"
				data-pilo-file-url={rawUrl}
				data-chat-search-reference=""
				title={rawUrl}
				disabled={!interactive}
				onClick={handleClick}
				className={`inline rounded-(--pilo-radius-sm) bg-foreground/[0.06] px-1.5 py-0.5 text-left font-mono text-[length:var(--pilo-code-font-size)] text-foreground transition-colors dark:bg-foreground/[0.09] ${
					interactive
						? "cursor-pointer underline decoration-primary/45 underline-offset-2 hover:bg-primary/10 hover:text-primary hover:decoration-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						: "cursor-default"
				}`}
			>
				{children}
			</button>
		);
	}

	return (
		<button
			type="button"
			data-pilo-file-url={rawUrl}
			data-chat-search-reference=""
			title={rawUrl}
			disabled={!interactive}
			onClick={handleClick}
			className={`inline break-all text-left transition-colors ${
				interactive
					? "cursor-pointer text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
					: "cursor-default text-foreground/90 underline decoration-border underline-offset-2"
			}`}
		>
			{children}
		</button>
	);
}

function ProjectMarkdownImage({
	projectId,
	path,
	mimeType,
	alt,
	readProjectImage,
	onImagePress,
}: {
	projectId: string | null | undefined;
	path: string;
	mimeType: string;
	alt: string;
	readProjectImage?: (projectId: string, path: string) => Promise<Uint8Array>;
	onImagePress?: (image: MarkdownImagePreview) => void;
}) {
	const cacheKey = projectId ? `${projectId}:${path}` : "";
	const [retryCount, setRetryCount] = useState(0);
	const [state, setState] = useState<ProjectImageState>(() => {
		const cached = cacheKey ? projectImageMemoryCache.get(cacheKey) : undefined;
		return cached
			? { type: "ready", url: cached.url, size: cached.size }
			: { type: "loading" };
	});

	useEffect(() => {
		if (!projectId || !readProjectImage) {
			setState({ type: "error" });
			return;
		}
		if (retryCount === 0) {
			const cached = projectImageMemoryCache.get(cacheKey);
			if (cached) {
				setState({ type: "ready", url: cached.url, size: cached.size });
				return;
			}
		}
		let cancelled = false;
		setState({ type: "loading" });
		void readProjectImage(projectId, path)
			.then((bytes) => {
				if (cancelled) return;
				if (bytes.length > MAX_CHAT_IMAGE_BYTES) {
					throw new Error("image exceeds chat size limit");
				}
				const url = `data:${mimeType};base64,${bytesToBase64(bytes)}`;
				cacheProjectImage(cacheKey, { url, size: bytes.length });
				setState({ type: "ready", url, size: bytes.length });
			})
			.catch(() => {
				if (!cancelled) setState({ type: "error" });
			});
		return () => {
			cancelled = true;
		};
	}, [projectId, path, mimeType, readProjectImage, cacheKey, retryCount]);

	const label = alt || fileBasename(path) || t("chat.image");

	if (state.type === "loading") {
		return (
			<span className="my-1.5 inline-block h-24 w-36 animate-pulse rounded-lg border border-border/60 bg-muted" />
		);
	}

	if (state.type === "error") {
		return (
			<button
				type="button"
				onClick={() => setRetryCount((n) => n + 1)}
				title={t("chat.loadImageFailed")}
				className="my-1.5 inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
			>
				<ImageOff className="size-4 shrink-0" />
				<span className="truncate">{label}</span>
				<RefreshCw className="size-3.5 shrink-0" />
			</button>
		);
	}

	return (
		<button
			type="button"
			aria-label={t("chat.viewImage", { name: label })}
			onClick={() =>
				onImagePress?.({
					url: state.url,
					name: label,
					size: state.size,
				})
			}
			className="my-1.5 inline-block max-w-full cursor-pointer overflow-hidden rounded-lg border border-foreground/10 bg-muted/40 transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
		>
			<img
				src={state.url}
				alt={label}
				className="block max-h-96 max-w-full object-contain"
			/>
		</button>
	);
}

export function MarkdownImage({
	src,
	alt,
	rawProjectSrc,
}: {
	src?: string;
	alt?: string;
	rawProjectSrc?: string;
}) {
	const media = useContext(MarkdownMediaContext);
	const raw = rawProjectSrc ?? src ?? "";
	const source = useMemo(
		() => resolveMarkdownImageSource(raw, media.imageBaseDirectory),
		[raw, media.imageBaseDirectory],
	);
	const label = alt || t("chat.image");

	if (source.type === "external") {
		return (
			<button
				type="button"
				aria-label={t("chat.viewImage", { name: label })}
				onClick={() =>
					media.onImagePress?.({
						url: source.url,
						name: alt || fileBasename(source.url) || t("chat.image"),
					})
				}
				className="my-1.5 inline-block max-w-full cursor-pointer overflow-hidden rounded-lg border border-foreground/10 bg-muted/40 transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
			>
				<img
					src={source.url}
					alt={label}
					loading="lazy"
					className="block max-h-96 max-w-full object-contain"
				/>
			</button>
		);
	}

	if (source.type === "project") {
		return (
			<ProjectMarkdownImage
				projectId={media.projectId}
				path={source.path}
				mimeType={source.mimeType}
				alt={alt ?? ""}
				readProjectImage={media.readProjectImage}
				onImagePress={media.onImagePress}
			/>
		);
	}

	// Absolute image file reference: allow clicking to open via file link handler.
	const absoluteImageLink =
		raw &&
		/^(?:file:|\/(?!\/)|[a-z]:[\\/])/i.test(raw) &&
		resolveChatImageMimeType({ name: raw, type: "" })
			? resolveChatFileLink(raw)
			: null;

	if (absoluteImageLink && media.onFileLink) {
		return (
			<button
				type="button"
				onClick={() => media.onFileLink?.(absoluteImageLink)}
				className="my-1.5 inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
			>
				<ImageOff className="size-4 shrink-0" />
				<span className="truncate">
					{alt || fileBasename(raw) || t("chat.image")}
				</span>
			</button>
		);
	}

	return (
		<span className="my-1.5 inline-flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 font-sans text-xs text-muted-foreground">
			<ImageOff className="size-3.5 shrink-0" />
			<span>{alt || t("chat.imageUnavailable")}</span>
		</span>
	);
}

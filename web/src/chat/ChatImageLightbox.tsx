import type { HostClient } from "@shared/api/host-client";
import type { ChatConversationImage } from "@shared/chat/conversation-types";
import {
	Download,
	ExternalLink,
	ImageOff,
	RefreshCw,
	X,
	ZoomIn,
	ZoomOut,
} from "lucide-react";
import { useEffect, useState } from "react";

import { t } from "../../../app/shell/i18n";
import { Dialog, DialogContent, DialogTitle } from "../ui";

function formatImageSize(bytes: number | undefined): string | null {
	if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return null;
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ImageLightbox({
	src,
	alt,
	size,
	onClose,
}: {
	src: string | null;
	alt: string;
	size?: number;
	onClose: () => void;
}) {
	const [zoom, setZoom] = useState(1);

	useEffect(() => {
		setZoom(1);
	}, [src]);

	const isExternal = Boolean(src && /^https?:\/\//i.test(src));
	const sizeText = formatImageSize(size);

	return (
		<Dialog
			open={src !== null}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent
				unstyled
				overlayClassName="bg-black/85 backdrop-blur-xs"
				aria-describedby={undefined}
				className="pilo-lightbox-content-motion fixed inset-0 z-[var(--z-dialog)] flex flex-col focus:outline-none"
				style={{
					paddingTop: "max(0.75rem, env(safe-area-inset-top, 0px))",
					paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))",
				}}
				onClick={onClose}
			>
				<DialogTitle className="sr-only">{alt}</DialogTitle>

				<div
					className="flex shrink-0 items-center justify-between gap-3 px-4 py-2 text-white"
					onClick={(e) => e.stopPropagation()}
				>
					<div className="min-w-0 flex-1">
						<div className="truncate text-sm font-medium">
							{alt || t("common.image")}
						</div>
						{sizeText ? (
							<div className="text-2xs tabular-nums text-white/65">
								{sizeText}
							</div>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{isExternal && src ? (
							<a
								href={src}
								target="_blank"
								rel="noopener noreferrer"
								aria-label={t("common.open")}
								title={t("common.open")}
								className="inline-flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
							>
								<ExternalLink className="size-4" />
							</a>
						) : null}
						{src ? (
							<a
								href={src}
								download={alt || "image.png"}
								aria-label={t("chat.saveImage")}
								title={t("chat.saveImage")}
								className="inline-flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
							>
								<Download className="size-4" />
							</a>
						) : null}
						<button
							type="button"
							onClick={onClose}
							aria-label={t("common.close")}
							className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
						>
							<X className="size-5" />
						</button>
					</div>
				</div>

				<div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
					{src ? (
						<img
							src={src}
							alt={alt}
							onClick={(e) => e.stopPropagation()}
							onDoubleClick={(e) => {
								e.stopPropagation();
								setZoom((z) => (z > 1 ? 1 : 2));
							}}
							style={
								zoom > 1
									? {
											width: `${Math.round(zoom * 100)}%`,
											maxWidth: "none",
											maxHeight: "none",
										}
									: undefined
							}
							className={`pilo-lightbox-image rounded-lg object-contain shadow-2xl transition-all duration-150 ${
								zoom > 1
									? "cursor-zoom-out"
									: "max-h-[75dvh] max-w-full cursor-zoom-in"
							}`}
						/>
					) : null}
				</div>

				<div
					className="flex shrink-0 items-center justify-center pb-2"
					onClick={(e) => e.stopPropagation()}
				>
					<div className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-xs text-white backdrop-blur-xs">
						<button
							type="button"
							disabled={zoom <= 1}
							onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(2)))}
							aria-label="-"
							className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
						>
							<ZoomOut className="size-4" />
						</button>
						<button
							type="button"
							onClick={() => setZoom(1)}
							className="min-w-12 cursor-pointer rounded-full px-2 py-1 text-center font-mono text-xs tabular-nums hover:bg-white/15"
						>
							{Math.round(zoom * 100)}%
						</button>
						<button
							type="button"
							disabled={zoom >= 4}
							onClick={() => setZoom((z) => Math.min(4, +(z + 0.5).toFixed(2)))}
							aria-label="+"
							className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
						>
							<ZoomIn className="size-4" />
						</button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function UserImageThumbnail({
	image,
	client,
	projectId,
	sessionPath,
	localUrl,
	onPreview,
}: {
	image: ChatConversationImage;
	client: HostClient;
	projectId: string | null;
	sessionPath: string | null;
	localUrl?: string;
	onPreview: (src: string, alt: string, size?: number) => void;
}) {
	const [objectUrl, setObjectUrl] = useState<string | null>(localUrl ?? null);
	const [byteSize, setByteSize] = useState<number | undefined>(undefined);
	const [status, setStatus] = useState<"loading" | "ready" | "error">(
		localUrl ? "ready" : "loading",
	);
	const [retryKey, setRetryKey] = useState(0);

	useEffect(() => {
		if (localUrl) {
			setObjectUrl(localUrl);
			setStatus("ready");
			return;
		}
		if (!projectId || !sessionPath) {
			setStatus("error");
			return;
		}
		let cancelled = false;
		let createdUrl: string | null = null;
		setStatus("loading");
		void client
			.readHistoryImage(projectId, sessionPath, image.id)
			.then((bytes) => {
				if (cancelled) return;
				const blob = new Blob([bytes], {
					type: image.mimeType || "image/png",
				});
				createdUrl = URL.createObjectURL(blob);
				setByteSize(bytes.length);
				setObjectUrl(createdUrl);
				setStatus("ready");
			})
			.catch(() => {
				if (!cancelled) setStatus("error");
			});
		return () => {
			cancelled = true;
			if (createdUrl) URL.revokeObjectURL(createdUrl);
		};
	}, [
		client,
		projectId,
		sessionPath,
		image.id,
		image.mimeType,
		localUrl,
		retryKey,
	]);

	if (status === "ready" && objectUrl) {
		return (
			<button
				type="button"
				onClick={() =>
					onPreview(objectUrl, image.name || t("common.image"), byteSize)
				}
				className="block cursor-pointer overflow-hidden rounded-lg border border-foreground/10 bg-background/40 transition-opacity hover:opacity-90"
			>
				<img
					src={objectUrl}
					alt={image.name || t("common.image")}
					className="size-20 object-cover"
					loading="lazy"
				/>
			</button>
		);
	}

	if (status === "loading") {
		return (
			<div className="size-20 animate-pulse rounded-lg border border-foreground/10 bg-muted" />
		);
	}

	return (
		<button
			type="button"
			onClick={() => setRetryKey((k) => k + 1)}
			title={t("chat.loadImageFailed")}
			className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-md border border-foreground/10 bg-background/50 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
		>
			<ImageOff className="size-3.5 shrink-0" />
			<span className="max-w-[140px] truncate">
				{image.name || t("common.image")}
			</span>
			<RefreshCw className="size-3 shrink-0" />
		</button>
	);
}

import type { HostClient } from "@shared/api/host-client";
import type { ChatConversationImage } from "@shared/chat/conversation-types";
import { ImageOff, RefreshCw } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";

import { t } from "../../../app/state/i18n";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { LoadErrorNotice } from "../ui/load-error-notice";
import type { ImageLightboxProps } from "./ImageLightboxModal";

function ImageLightboxLoadError({ src, alt, onClose }: ImageLightboxProps) {
	if (src === null) return null;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent aria-describedby={undefined}>
				<DialogTitle className="sr-only">
					{alt || t("common.image")}
				</DialogTitle>
				<LoadErrorNotice onClose={onClose} />
			</DialogContent>
		</Dialog>
	);
}

const ImageLightboxModal = lazy(() =>
	import("./ImageLightboxModal").then(
		(mod) => ({ default: mod.ImageLightboxModal }),
		() => ({ default: ImageLightboxLoadError }),
	),
);

export function ImageLightbox(props: ImageLightboxProps) {
	const [mounted, setMounted] = useState(props.src !== null);

	useEffect(() => {
		if (props.src !== null) setMounted(true);
	}, [props.src]);

	if (!mounted && props.src === null) return null;

	return (
		<Suspense fallback={null}>
			<ImageLightboxModal {...props} />
		</Suspense>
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

import type { ChatMention } from "@shared/chat/chat-mentions";
import { fileBasename } from "@shared/chat/chat-tool-result";
import { FileCode2, MessageSquare, X } from "lucide-react";

import { t } from "../../../app/state/i18n";
import type { WebComposerImage } from "./web-composer-controller";

export interface ComposerAttachmentShelfProps {
	images: readonly WebComposerImage[];
	references: readonly ChatMention[];
	disabled: boolean;
	onPreviewImage?: (src: string, alt: string) => void;
	onRemoveImage: (id: string) => void;
	onOpenFile?: (path: string) => void;
	onRemoveMention: (mention: ChatMention) => void;
}

export function ComposerAttachmentShelf({
	images,
	references,
	disabled,
	onPreviewImage,
	onRemoveImage,
	onOpenFile,
	onRemoveMention,
}: ComposerAttachmentShelfProps) {
	if (images.length === 0 && references.length === 0) return null;

	return (
		<div className="scrollbar-pro flex max-h-32 flex-wrap items-center gap-1.5 overflow-y-auto p-1">
			{images.map((img) => {
				const dataUrl = `data:${img.mimeType};base64,${img.data}`;
				return (
					<div
						key={img.id}
						className="pilo-chip-enter flex h-11 min-w-0 max-w-48 items-center rounded-md bg-muted/70 lg:h-7"
					>
						<button
							type="button"
							onClick={() => onPreviewImage?.(dataUrl, img.name)}
							className="flex h-full min-w-11 flex-1 cursor-pointer items-center gap-1.5 pr-1 pl-2 text-left lg:min-w-0"
						>
							<img
								src={dataUrl}
								alt={img.name}
								className="size-4 shrink-0 rounded-[3px] border border-foreground/10 object-cover"
							/>
							<span className="min-w-0 shrink truncate text-xs leading-snug text-foreground">
								{img.name}
							</span>
						</button>
						<button
							type="button"
							disabled={disabled}
							onPointerDown={(e) => e.preventDefault()}
							onClick={() => onRemoveImage(img.id)}
							aria-label={t("chat.removeAttachment", { name: img.name })}
							className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-r-md text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-45 lg:size-7"
						>
							<X className="size-3.5" />
						</button>
					</div>
				);
			})}

			{references.map((mention) => {
				const { kind, path } = mention;
				const isSession = kind === "session";
				const shortName = isSession
					? mention.session.title
					: fileBasename(path) || path;
				const Icon = isSession ? MessageSquare : FileCode2;
				const Preview = isSession ? "span" : "button";
				return (
					<div
						key={`${kind}:${path}`}
						title={
							isSession ? `${shortName} · ${mention.session.projectName}` : path
						}
						className="pilo-chip-enter flex h-11 min-w-0 max-w-48 items-center rounded-md bg-muted/70 lg:h-7"
					>
						<Preview
							type={isSession ? undefined : "button"}
							onClick={isSession ? undefined : () => onOpenFile?.(path)}
							className={`flex h-full min-w-11 flex-1 items-center gap-1.5 pr-1 pl-2 text-left lg:min-w-0${isSession ? "" : " cursor-pointer"}`}
						>
							<Icon className="size-3.5 shrink-0 text-muted-foreground" />
							<span
								translate="no"
								className="notranslate min-w-0 shrink truncate text-xs leading-snug text-foreground"
							>
								{shortName}
							</span>
						</Preview>
						<button
							type="button"
							disabled={disabled}
							onPointerDown={(e) => e.preventDefault()}
							onClick={() => onRemoveMention(mention)}
							aria-label={t("chat.removeAttachment", {
								name: shortName,
							})}
							className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-r-md text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-45 lg:size-7"
						>
							<X className="size-3.5" />
						</button>
					</div>
				);
			})}
		</div>
	);
}

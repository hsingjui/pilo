import type { ChatFileLink } from "@shared/chat/chat-markdown-links";
import { createContext } from "react";

export interface MarkdownImagePreview {
	url: string;
	name: string;
	size?: number;
}

export interface MarkdownMediaScope {
	projectId?: string | null;
	projectPath?: string | null;
	imageBaseDirectory?: string;
	readProjectImage?: (projectId: string, path: string) => Promise<Uint8Array>;
	onFileLink?: (link: ChatFileLink) => void;
	onImagePress?: (image: MarkdownImagePreview) => void;
	onCopyFeedback?: (copied: boolean) => void;
}

export const MarkdownMediaContext = createContext<MarkdownMediaScope>({});

export const MarkdownStreamingContext = createContext(false);

export const MarkdownLinkLabelContext = createContext(false);

export const MarkdownInlineCopyHintContext = createContext<string | undefined>(
	undefined,
);

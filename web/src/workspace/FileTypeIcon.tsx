import {
	classifyFileType,
	type FileTypeKind,
} from "@shared/chat/file-type-icon";
import {
	Atom,
	Code2,
	File,
	FileArchive,
	FileCode2,
	FileCog,
	FileImage,
	FileJson,
	FileSpreadsheet,
	FileTerminal,
	FileText,
	type LucideIcon,
} from "lucide-react";

import { useSignal } from "../reactive/react";
import { resolvedDarkMode } from "../remote/theme";

type FileTypeVisual = {
	icon: LucideIcon;
	light: string;
	dark: string;
};

const FILE_TYPE_VISUALS: Record<
	Exclude<FileTypeKind, "file">,
	FileTypeVisual
> = {
	react: { icon: Atom, light: "#0e7490", dark: "#38bdf8" },
	typescript: { icon: FileCode2, light: "#1d4ed8", dark: "#60a5fa" },
	javascript: { icon: FileCode2, light: "#b45309", dark: "#fbbf24" },
	rust: { icon: FileCode2, light: "#c2410c", dark: "#fb923c" },
	python: { icon: FileCode2, light: "#047857", dark: "#34d399" },
	go: { icon: FileCode2, light: "#0284c7", dark: "#38bdf8" },
	json: { icon: FileJson, light: "#a16207", dark: "#facc15" },
	markdown: { icon: FileText, light: "#4f46e5", dark: "#a5b4fc" },
	style: { icon: FileCode2, light: "#be185d", dark: "#f472b6" },
	markup: { icon: FileCode2, light: "#c2410c", dark: "#fb923c" },
	config: { icon: FileCog, light: "#475569", dark: "#94a3b8" },
	shell: { icon: FileTerminal, light: "#15803d", dark: "#4ade80" },
	database: { icon: FileSpreadsheet, light: "#0f766e", dark: "#2dd4bf" },
	image: { icon: FileImage, light: "#9333ea", dark: "#c084fc" },
	archive: { icon: FileArchive, light: "#92400e", dark: "#d97706" },
	code: { icon: Code2, light: "#4338ca", dark: "#818cf8" },
};

export function FileTypeIcon({
	path,
	className = "size-4 shrink-0",
}: {
	path: string;
	className?: string;
}) {
	const dark = useSignal(resolvedDarkMode);
	const kind = classifyFileType(path);
	if (kind === "file") {
		return <File className={`${className} text-muted-foreground`} />;
	}
	const visual = FILE_TYPE_VISUALS[kind];
	const IconComponent = visual.icon;
	return (
		<IconComponent
			className={className}
			style={{ color: dark ? visual.dark : visual.light }}
		/>
	);
}

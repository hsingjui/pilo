import { rehypeProjectImages } from "@shared/chat/chat-markdown-images";
import {
	extractTrailingLineRange,
	fileLinkPreviewKind,
	formatChatFileLinkHref,
	rehypeFileLinks,
	rehypeRelativeFileLinks,
	resolveChatFileLink,
	resolveInlineCodeFileLink,
	splitPlainTextFileLinks,
} from "@shared/chat/chat-markdown-links";
import {
	defaultRehypePlugins,
	type MathPlugin,
	type StreamdownProps,
} from "streamdown";

type HighlightResult = {
	html: string;
};

type HastNode = {
	type?: string;
	value?: string;
	tagName?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
};

const FILE_LINK_SENTINEL = "https://pilo.invalid/file-link";

function plainHastText(nodes: readonly HastNode[] | undefined): string {
	if (!nodes) return "";
	let out = "";
	for (const node of nodes) {
		if (node.type === "text" && typeof node.value === "string") {
			out += node.value;
		} else if (Array.isArray(node.children)) {
			out += plainHastText(node.children);
		}
	}
	return out;
}

function makeFileLinkElement(
	href: string,
	text: string,
	inlineCode = false,
): HastNode {
	return {
		type: "element",
		tagName: "a",
		properties: {
			href: FILE_LINK_SENTINEL,
			"data-pilo-file-url": href,
			...(inlineCode ? { "data-pilo-file-inline-code": "1" } : {}),
		},
		children: [{ type: "text", value: text }],
	};
}

function rehypeChatFileLinks(projectPath?: string) {
	return (tree: HastNode) => {
		const visit = (node: HastNode, inPre: boolean, inLink: boolean) => {
			if (node.type === "element") {
				const tag = node.tagName ?? "";
				if (tag === "script" || tag === "style") return;
				if (tag === "pre") {
					return;
				}
				if (tag === "a" && node.properties) {
					const existingFileUrl = node.properties["data-pilo-file-url"];
					if (typeof existingFileUrl === "string" && existingFileUrl) {
						const resolved = resolveChatFileLink(existingFileUrl, projectPath);
						if (resolved) {
							let target = resolved;
							if (!resolved.lineRange) {
								const labelText = plainHastText(node.children).trim();
								const labelResolved = labelText
									? resolveChatFileLink(labelText, projectPath)
									: null;
								if (
									labelResolved?.lineRange &&
									labelResolved.url === resolved.url
								) {
									target = labelResolved;
								}
							}
							node.properties["data-pilo-file-url"] =
								formatChatFileLinkHref(target);
						}
						node.properties.href = FILE_LINK_SENTINEL;
						return;
					}
					const href =
						typeof node.properties.href === "string"
							? node.properties.href
							: "";
					if (href && !/^(?:https?:|mailto:|#)/i.test(href)) {
						const resolved = resolveChatFileLink(href, projectPath);
						if (resolved) {
							let target = resolved;
							if (!resolved.lineRange) {
								const labelText = plainHastText(node.children).trim();
								const labelResolved = labelText
									? resolveChatFileLink(labelText, projectPath)
									: null;
								if (
									labelResolved?.lineRange &&
									labelResolved.url === resolved.url
								) {
									target = labelResolved;
								}
							}
							node.properties["data-pilo-file-url"] =
								formatChatFileLinkHref(target);
							node.properties.href = FILE_LINK_SENTINEL;
							return;
						}
					}
					return;
				}
			}

			const children = node.children;
			if (!Array.isArray(children) || children.length === 0) return;

			if (inPre || inLink) {
				for (const child of children) visit(child, inPre, inLink);
				return;
			}

			const nextChildren: HastNode[] = [];
			let mutated = false;

			for (let i = 0; i < children.length; i += 1) {
				const child = children[i];
				if (
					child.type === "element" &&
					child.tagName === "code" &&
					!String(child.properties?.className ?? "").includes("language-")
				) {
					const codeText = plainHastText(child.children);
					const resolved = resolveInlineCodeFileLink(codeText, projectPath);
					if (resolved) {
						let link = resolved;
						let trailingSuffix = "";
						const next = children[i + 1];
						const canHaveLineRange =
							fileLinkPreviewKind(
								decodeURIComponent(new URL(resolved.url).pathname),
							) !== null;
						if (
							!resolved.lineRange &&
							canHaveLineRange &&
							next?.type === "text" &&
							typeof next.value === "string"
						) {
							const trailing = extractTrailingLineRange(next.value);
							if (trailing) {
								link = { ...resolved, lineRange: trailing.lineRange };
								if (trailing.consumeLength > 0) {
									trailingSuffix = next.value.slice(0, trailing.consumeLength);
									const remainder = next.value.slice(trailing.consumeLength);
									if (remainder) {
										children[i + 1] = { ...next, value: remainder };
									} else {
										i += 1;
									}
								}
							}
						}
						nextChildren.push(
							makeFileLinkElement(
								formatChatFileLinkHref(link),
								codeText + trailingSuffix,
								true,
							),
						);
						mutated = true;
						continue;
					}
				}

				if (
					child.type === "text" &&
					typeof child.value === "string" &&
					(projectPath || /file:\/\//i.test(child.value))
				) {
					const segments = splitPlainTextFileLinks(child.value, projectPath);
					if (segments.length > 1 || segments[0]?.type === "link") {
						for (const segment of segments) {
							if (segment.type === "text") {
								nextChildren.push({ type: "text", value: segment.text });
							} else {
								nextChildren.push(
									makeFileLinkElement(
										formatChatFileLinkHref(segment.link),
										segment.text,
										false,
									),
								);
							}
						}
						mutated = true;
						continue;
					}
				}

				visit(
					child,
					inPre || (child.type === "element" && child.tagName === "pre"),
					inLink || (child.type === "element" && child.tagName === "a"),
				);
				nextChildren.push(child);
			}

			if (mutated) {
				node.children = nextChildren;
			}
		};

		visit(tree, false, false);
	};
}

function buildSanitizePlugin() {
	const base = defaultRehypePlugins.sanitize;
	if (Array.isArray(base) && base.length >= 2) {
		const [plugin, rawSchema] = base;
		const schema = rawSchema as {
			protocols?: Record<string, string[]>;
			[key: string]: unknown;
		};
		const hrefProtocols = Array.isArray(schema.protocols?.href)
			? schema.protocols.href
			: ["http", "https", "mailto"];
		const nextHref = hrefProtocols.includes("file")
			? hrefProtocols
			: [...hrefProtocols, "file"];
		return [
			plugin,
			{
				...schema,
				protocols: {
					...schema.protocols,
					href: nextHref,
				},
			},
		];
	}
	return base;
}

const SANITIZE_WITH_FILE_PROTOCOL = buildSanitizePlugin();

/**
 * Security-preserving rehype pipeline aligned with Pilo Desktop/nsh:
 * raw -> rehypeRelativeFileLinks -> sanitize (+file href) -> rehypeFileLinks
 * -> rehypeChatFileLinks -> rehypeProjectImages -> harden
 */
export function buildMarkdownRehypePlugins(
	projectPath?: string,
): NonNullable<StreamdownProps["rehypePlugins"]> {
	const plugins: unknown[] = [];
	if (defaultRehypePlugins.raw) {
		plugins.push(defaultRehypePlugins.raw);
	}
	plugins.push(rehypeRelativeFileLinks);
	if (SANITIZE_WITH_FILE_PROTOCOL) {
		plugins.push(SANITIZE_WITH_FILE_PROTOCOL);
	}
	if (defaultRehypePlugins.undoubleClobberPrefix) {
		plugins.push(defaultRehypePlugins.undoubleClobberPrefix);
	}
	plugins.push(rehypeFileLinks);
	plugins.push(() => rehypeChatFileLinks(projectPath));
	plugins.push(rehypeProjectImages);
	if (defaultRehypePlugins.harden) {
		plugins.push(defaultRehypePlugins.harden);
	}
	return plugins as NonNullable<StreamdownProps["rehypePlugins"]>;
}

let shikiPromise: Promise<typeof import("shiki")> | null = null;
let mathPluginPromise: Promise<MathPlugin | null> | null = null;
let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let mermaidInitializedTheme: "dark" | "default" | null = null;
let mermaidIdSeq = 0;

export function hasMathSyntax(text: string): boolean {
	return /(?:\$\$[\s\S]+?\$\$|\$[^$\n]+\$)/.test(text);
}

export function loadMathPlugin(): Promise<MathPlugin | null> {
	if (!mathPluginPromise) {
		mathPluginPromise = Promise.all([
			import("@streamdown/math"),
			import("katex/dist/katex.min.css"),
		])
			.then(([mod]) => mod.createMathPlugin({ singleDollarTextMath: true }))
			.catch(() => null);
	}
	return mathPluginPromise;
}

export async function highlightCodeWithShiki(
	code: string,
	language: string,
	dark: boolean,
): Promise<HighlightResult | null> {
	try {
		if (!shikiPromise) {
			shikiPromise = import("shiki");
		}
		const shiki = await shikiPromise;
		const lang = language.trim().toLowerCase() || "text";
		const theme = dark ? "github-dark" : "github-light";
		const html = await shiki.codeToHtml(code, {
			lang: lang as Parameters<typeof shiki.codeToHtml>[1]["lang"],
			theme,
		});
		return { html };
	} catch {
		return null;
	}
}

export async function renderMermaidSvg(
	chart: string,
	dark: boolean,
): Promise<string | null> {
	try {
		if (!mermaidPromise) {
			mermaidPromise = import("mermaid");
		}
		const { default: mermaid } = await mermaidPromise;
		const theme = dark ? "dark" : "default";
		if (mermaidInitializedTheme !== theme) {
			mermaid.initialize({
				startOnLoad: false,
				theme,
				securityLevel: "strict",
			});
			mermaidInitializedTheme = theme;
		}
		const id = `pilo-mermaid-${++mermaidIdSeq}`;
		const { svg } = await mermaid.render(id, chart);
		return svg;
	} catch {
		return null;
	}
}

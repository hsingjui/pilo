import type { MathPlugin } from "streamdown";

type HighlightResult = {
	html: string;
};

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

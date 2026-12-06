import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Writes text to the system clipboard, falling back to a hidden textarea when
 * `navigator.clipboard` is unavailable (for example over LAN HTTP).
 */
export async function writeTextToClipboard(text: string): Promise<boolean> {
	if (!text) return false;
	if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			// Fall through to execCommand fallback below.
		}
	}
	if (typeof document === "undefined" || !document.body) {
		return false;
	}
	const textarea = document.createElement("textarea");
	textarea.value = text;
	textarea.readOnly = true;
	textarea.setAttribute("aria-hidden", "true");
	textarea.style.position = "fixed";
	textarea.style.top = "0";
	textarea.style.left = "0";
	textarea.style.width = "1px";
	textarea.style.height = "1px";
	textarea.style.padding = "0";
	textarea.style.border = "0";
	textarea.style.opacity = "0";
	textarea.style.pointerEvents = "none";
	const activeElement =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	document.body.appendChild(textarea);
	try {
		textarea.focus({ preventScroll: true });
		textarea.select();
		textarea.setSelectionRange(0, text.length);
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		document.body.removeChild(textarea);
		activeElement?.focus?.({ preventScroll: true });
	}
}

/**
 * Writes text to the system clipboard and tracks transient copied feedback,
 * cleaning up any pending reset timer on unmount.
 */
export function useCopyFeedback(resetDelayMs = 1500): {
	copied: boolean;
	copy: (text: string) => Promise<boolean>;
} {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) {
				window.clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
	}, []);

	const copy = useCallback(
		async (text: string): Promise<boolean> => {
			if (!text) return false;
			const ok = await writeTextToClipboard(text);
			if (ok) {
				setCopied(true);
				if (timerRef.current !== null) {
					window.clearTimeout(timerRef.current);
				}
				timerRef.current = window.setTimeout(() => {
					timerRef.current = null;
					setCopied(false);
				}, resetDelayMs);
			}
			return ok;
		},
		[resetDelayMs],
	);

	return { copied, copy };
}

export interface CopyButtonProps {
	text: string;
	copyLabel: string;
	copiedLabel: string;
	className?: string;
	iconClassName?: string;
	resetDelayMs?: number;
}

export function CopyButton({
	text,
	copyLabel,
	copiedLabel,
	className = "",
	iconClassName = "size-3.5",
	resetDelayMs = 1500,
}: CopyButtonProps) {
	const { copied, copy } = useCopyFeedback(resetDelayMs);
	if (!text) return null;

	const label = copied ? copiedLabel : copyLabel;
	return (
		<button
			type="button"
			onClick={() => copy(text)}
			aria-label={label}
			title={label}
			className={className}
		>
			{copied ? (
				<Check
					className={`chat-copy-success-icon text-status-success ${iconClassName}`}
				/>
			) : (
				<Copy className={iconClassName} />
			)}
		</button>
	);
}

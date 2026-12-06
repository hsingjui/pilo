import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Writes text to the system clipboard and tracks transient copied feedback,
 * cleaning up any pending reset timer on unmount.
 */
export function useCopyFeedback(resetDelayMs = 1500): {
	copied: boolean;
	copy: (text: string) => void;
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
		(text: string) => {
			if (!text) return;
			void navigator.clipboard?.writeText(text).then(() => {
				setCopied(true);
				if (timerRef.current !== null) {
					window.clearTimeout(timerRef.current);
				}
				timerRef.current = window.setTimeout(() => {
					timerRef.current = null;
					setCopied(false);
				}, resetDelayMs);
			});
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

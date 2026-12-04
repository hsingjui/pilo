import type {
	EarlyBootDraft,
	EarlyBootHandle,
} from "@shared/remote-early-boot";
import { browserGlobal, browserPage } from "./web-remote-browser";

type EarlyBootWindow = {
	piloEarlyBoot?: EarlyBootHandle;
};

export function readEarlyBootHandle(): EarlyBootHandle | null {
	try {
		const page = browserPage() as EarlyBootWindow;
		if (page.piloEarlyBoot) return page.piloEarlyBoot;
	} catch {
		// Ignore restricted parent access.
	}
	try {
		const current = browserGlobal() as EarlyBootWindow;
		return current.piloEarlyBoot ?? null;
	} catch {
		return null;
	}
}

export function consumeEarlyBootDraft(): EarlyBootDraft | null {
	try {
		return readEarlyBootHandle()?.consumeDraft?.() ?? null;
	} catch {
		return null;
	}
}

export function dismissEarlyBootShell(): void {
	try {
		readEarlyBootHandle()?.dismissShell?.();
	} catch {
		// Ignore host DOM errors when running outside a browser shell.
	}
}

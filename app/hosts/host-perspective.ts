import { type Accessor, platform, signal } from "nsh";

/**
 * The Host whose Connections, Projects and Sessions the window shows: the
 * embedded Host (this machine) or a remote one, named and described from
 * that Host's point of view.
 */
export type HostPerspective = {
	/** The remote Host's name; `null` for this machine's embedded Host. */
	remoteName: string | null;
	/** The Host's platform (`macos`, `windows`, `linux`), which decides WSL. */
	platform: string;
};

const LOCAL_PERSPECTIVE: HostPerspective = {
	remoteName: null,
	platform: platform.os,
};

const source = signal<Accessor<HostPerspective | null>>(() => null);

/** The shown Host's perspective (reactive). */
export function hostPerspective(): HostPerspective {
	return source()() ?? LOCAL_PERSPECTIVE;
}

export function setHostPerspectiveSource(
	read: Accessor<HostPerspective | null>,
): void {
	source.set(read);
}

/** Whether the shown Host runs on Windows, where WSL connections exist. */
export function hostSupportsWsl(): boolean {
	return hostPerspective().platform === "windows";
}

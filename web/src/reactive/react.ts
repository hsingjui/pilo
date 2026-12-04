import {
	type DependencyList,
	useEffect,
	useRef,
	useSyncExternalStore,
} from "react";
import {
	computed as preactComputed,
	effect as preactEffect,
} from "@preact/signals-core";

import { type Accessor, createScope, untracked } from "./index";

/**
 * Subscribes a React component to a reactive `Accessor` (`signal`, `computed`,
 * or inline derived selector) via `useSyncExternalStore`.
 */
export function useSignal<T>(accessor: Accessor<T>): T {
	const accessorRef = useRef(accessor);
	accessorRef.current = accessor;

	const derivedRef = useRef<ReturnType<typeof preactComputed<T>> | null>(null);
	if (derivedRef.current === null) {
		derivedRef.current = preactComputed(() => accessorRef.current());
	}
	const derived = derivedRef.current;

	return useSyncExternalStore(
		(onStoreChange) => {
			let initialized = false;
			return preactEffect(() => {
				void derived.value;
				if (initialized) {
					onStoreChange();
				} else {
					initialized = true;
				}
			});
		},
		() => untracked(() => derived.value),
		() => untracked(() => derived.value),
	);
}

/**
 * Runs a reactive setup function inside a scoped owner tied to React's
 * component lifecycle, disposing all nested `effect`s and `cleanup`s on unmount.
 */
export function useReactiveScope(
	setup: () => void,
	deps: DependencyList = [],
): void {
	useEffect(() => {
		let dispose: (() => void) | undefined;
		createScope((stop) => {
			dispose = stop;
			setup();
		});
		return () => {
			dispose?.();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, deps);
}

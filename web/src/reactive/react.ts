import { useCallback, useRef, useSyncExternalStore } from "react";
import {
	computed as preactComputed,
	effect as preactEffect,
} from "@preact/signals-core";

import { type Accessor, untracked } from "./index";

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

	const subscribe = useCallback(
		(onStoreChange: () => void) => {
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
		[derived],
	);
	const getSnapshot = useCallback(
		() => untracked(() => derived.value),
		[derived],
	);

	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

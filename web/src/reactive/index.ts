import {
	batch as preactBatch,
	computed as preactComputed,
	effect as preactEffect,
	signal as preactSignal,
	untracked as preactUntracked,
} from "@preact/signals-core";

export type Accessor<T> = () => T;

export interface SignalOptions<T> {
	equals?: false | ((previous: T, next: T) => boolean);
}

export interface ComputedOptions<T> {
	equals?: false | ((previous: T, next: T) => boolean);
}

export interface Signal<T> extends Accessor<T> {
	set(value: T): void;
	update(fn: (current: T) => T): void;
	peek(): T;
}

export type LifecycleState = "active" | "inactive" | "background";

export interface ReactiveContext<T> extends Accessor<T> {
	readonly id: symbol;
	readonly defaultValue: T;
	provide<R>(value: T, fn: () => R): R;
}

interface Scope {
	parent: Scope | null;
	cleanups: Array<() => void>;
	contexts: Map<symbol, unknown> | null;
	disposed: boolean;
}

let currentScope: Scope | null = null;

function runCleanups(scope: Scope): void {
	const callbacks = scope.cleanups;
	if (callbacks.length === 0) return;
	scope.cleanups = [];
	for (let i = callbacks.length - 1; i >= 0; i -= 1) {
		callbacks[i]?.();
	}
}

function disposeScope(scope: Scope): void {
	if (scope.disposed) return;
	scope.disposed = true;
	runCleanups(scope);
}

export function createScope<T>(fn: (dispose: () => void) => T): T {
	const scope: Scope = {
		parent: currentScope,
		cleanups: [],
		contexts: null,
		disposed: false,
	};
	const dispose = () => disposeScope(scope);
	if (currentScope && !currentScope.disposed) {
		currentScope.cleanups.push(dispose);
	}
	const previous = currentScope;
	currentScope = scope;
	try {
		return fn(dispose);
	} finally {
		currentScope = previous;
	}
}

export function cleanup(fn: () => void): void {
	if (!currentScope) return;
	if (currentScope.disposed) {
		fn();
		return;
	}
	currentScope.cleanups.push(fn);
}

export function signal<T>(
	initialValue: T,
	options?: SignalOptions<T>,
): Signal<T> {
	const equals = options?.equals;
	const raw = preactSignal<T>(initialValue);
	const version = equals === false ? preactSignal(0) : null;

	const read = (() => {
		if (version) void version.value;
		return raw.value;
	}) as Signal<T>;

	read.peek = () => raw.peek();

	read.set = (next: T) => {
		if (equals === false) {
			preactBatch(() => {
				raw.value = next;
				if (version) version.value = version.peek() + 1;
			});
			return;
		}
		const prev = raw.peek();
		if (typeof equals === "function") {
			if (equals(prev, next)) return;
		} else if (Object.is(prev, next)) {
			return;
		}
		raw.value = next;
	};

	read.update = (fn: (current: T) => T) => {
		read.set(fn(raw.peek()));
	};

	return read;
}

export function computed<T>(
	fn: () => T,
	options?: ComputedOptions<T>,
): Accessor<T> {
	const equals = options?.equals;
	if (typeof equals === "function") {
		let hasValue = false;
		let previous!: T;
		const inner = preactComputed<T>(() => {
			const next = fn();
			if (hasValue && equals(previous, next)) {
				return previous;
			}
			previous = next;
			hasValue = true;
			return next;
		});
		return () => inner.value;
	}

	if (equals === false) {
		let rev = 0;
		const inner = preactComputed<{ value: T; rev: number }>(() => ({
			value: fn(),
			rev: ++rev,
		}));
		return () => inner.value.value;
	}

	const inner = preactComputed(fn);
	return () => inner.value;
}

export function effect(fn: () => void | (() => void)): () => void {
	const parentScope = currentScope;
	const effectScope: Scope = {
		parent: parentScope,
		cleanups: [],
		contexts: null,
		disposed: false,
	};

	let disposed = false;
	const stop = preactEffect(() => {
		if (disposed) return;
		runCleanups(effectScope);
		const previous = currentScope;
		currentScope = effectScope;
		let returnedCleanup: void | (() => void);
		try {
			returnedCleanup = fn();
		} finally {
			currentScope = previous;
		}
		if (typeof returnedCleanup === "function") {
			effectScope.cleanups.push(returnedCleanup);
		}
	});

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		stop();
		disposeScope(effectScope);
	};

	if (parentScope && !parentScope.disposed) {
		parentScope.cleanups.push(dispose);
	}

	return dispose;
}

export function batch<T>(fn: () => T): T {
	return preactBatch(fn);
}

export function untracked<T>(fn: () => T): T {
	return preactUntracked(fn);
}

export function context<T>(defaultValue: T): ReactiveContext<T> {
	const id = Symbol("pilo.reactive.context");

	const reader = (() => {
		let scope = currentScope;
		while (scope) {
			if (scope.contexts?.has(id)) {
				return scope.contexts.get(id) as T;
			}
			scope = scope.parent;
		}
		return defaultValue;
	}) as ReactiveContext<T>;

	Object.defineProperty(reader, "id", { value: id });
	Object.defineProperty(reader, "defaultValue", { value: defaultValue });
	reader.provide = <R>(value: T, fn: () => R): R => {
		const scope: Scope = {
			parent: currentScope,
			cleanups: [],
			contexts: new Map([[id, value]]),
			disposed: false,
		};
		if (currentScope && !currentScope.disposed) {
			currentScope.cleanups.push(() => disposeScope(scope));
		}
		const previous = currentScope;
		currentScope = scope;
		try {
			return fn();
		} finally {
			currentScope = previous;
		}
	};

	return reader;
}

function readDocumentLifecycle(): LifecycleState {
	if (typeof document === "undefined") return "active";
	return document.visibilityState === "hidden" ? "background" : "active";
}

const lifecycleSignal = signal<LifecycleState>(readDocumentLifecycle());
let lifecycleListenerInstalled = false;

function ensureLifecycleListener(): void {
	if (lifecycleListenerInstalled || typeof document === "undefined") return;
	lifecycleListenerInstalled = true;
	document.addEventListener("visibilitychange", () => {
		lifecycleSignal.set(readDocumentLifecycle());
	});
}

export const lifecycle: Accessor<LifecycleState> = () => {
	ensureLifecycleListener();
	return lifecycleSignal();
};

/** Test helper to simulate foreground/background transitions deterministically. */
export function __setLifecycleForTesting(state: LifecycleState): void {
	lifecycleSignal.set(state);
}

function detectInitialLocale(): string {
	if (typeof navigator !== "undefined" && navigator.language) {
		return navigator.language;
	}
	return "en-US";
}

const localeSignal = signal<string>(detectInitialLocale());

export const locale: Accessor<string> = () => localeSignal();

export function setLocale(next: string): void {
	localeSignal.set(next);
	if (typeof document !== "undefined" && document.documentElement) {
		document.documentElement.lang = next;
	}
}

export const platform = {
	os: "web" as const,
	desktop: false,
	idiom: "web" as const,
};

export async function openUrl(url: string): Promise<void> {
	if (typeof window !== "undefined" && typeof window.open === "function") {
		window.open(url, "_blank", "noopener,noreferrer");
	}
}

const memoryStorage = new Map<string, string>();

function browserLocalStorage(): {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
} | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

export const Storage = {
	async getItem(key: string): Promise<string | null> {
		const storage = browserLocalStorage();
		if (storage) {
			try {
				return storage.getItem(key);
			} catch {
				// Fall through to in-memory storage.
			}
		}
		return memoryStorage.get(key) ?? null;
	},
	async setItem(key: string, value: string): Promise<void> {
		const storage = browserLocalStorage();
		if (storage) {
			try {
				storage.setItem(key, value);
				return;
			} catch {
				// Fall through to in-memory storage.
			}
		}
		memoryStorage.set(key, value);
	},
	async removeItem(key: string): Promise<void> {
		const storage = browserLocalStorage();
		if (storage) {
			try {
				storage.removeItem(key);
				return;
			} catch {
				// Fall through to in-memory storage.
			}
		}
		memoryStorage.delete(key);
	},
};

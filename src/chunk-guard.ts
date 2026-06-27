import { createNoopClog, type Logger } from "@marianmeres/clog";
import { isBrowser } from "./is-browser.ts";

const LOGGER_NS = "version-monitor:chunk-guard";
const DEFAULT_STORAGE_KEY = "version-monitor:reloaded";
const DEFAULT_GRACE_MS = 10_000;

const NOOP_LOGGER: Logger = createNoopClog(LOGGER_NS);

/**
 * Cross-browser stale-chunk-error message patterns. After a deploy, a lazy
 * `import()` of a now-missing hashed chunk rejects with one of these.
 */
const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
	/Failed to fetch dynamically imported module/i, // Chromium
	/error loading dynamically imported module/i, // WebKit / Safari
	/Importing a module script failed/i, // Firefox
	/Unable to preload (CSS|module) for/i, // Vite __vitePreload preload failure (CSS/module dep)
];

/** Best-effort extraction of a message string from an arbitrary error/event. */
function errorMessage(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	if (error && typeof error === "object") {
		const o = error as Record<string, unknown>;
		if (o.reason !== undefined) return errorMessage(o.reason); // PromiseRejectionEvent
		if (typeof o.message === "string" && o.message) return o.message; // Error-like
		if (o.error !== undefined) return errorMessage(o.error); // ErrorEvent.error
		if (typeof o.message === "string") return o.message; // empty-string fallback
	}
	return "";
}

/** Resolves after `ms` milliseconds. */
function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Determines whether an error (or error-bearing event) is a stale-chunk load
 * error. Matches the known Chromium / WebKit / Firefox messages. Exported for
 * reuse in custom handlers.
 *
 * @param error - An `Error`, a `PromiseRejectionEvent`, an `ErrorEvent`, or a
 * raw message string.
 * @returns `true` when the error looks like a dynamic-import / chunk-load
 * failure.
 */
export function isChunkLoadError(error: unknown): boolean {
	const message = errorMessage(error);
	if (!message) return false;
	return CHUNK_ERROR_PATTERNS.some((re) => re.test(message));
}

/**
 * Loop-guarded reaction: react at most once per `graceMs` window (tracked in
 * `sessionStorage`) so a genuinely-missing chunk can't trigger an infinite
 * reload. When `sessionStorage` is unavailable, the reaction proceeds without
 * the guard.
 */
function reactOnce(
	error: unknown,
	storageKey: string,
	graceMs: number,
	onStale: (error: unknown) => void,
	logger: Logger,
): void {
	try {
		const last = Number(globalThis.sessionStorage?.getItem(storageKey)) || 0;
		const now = Date.now();
		if (last && now - last < graceMs) {
			logger.warn(
				`stale-chunk reaction suppressed (within ${graceMs}ms grace)`,
			);
			return; // let the error surface; don't reload-loop
		}
		globalThis.sessionStorage?.setItem(storageKey, String(now));
	} catch {
		// sessionStorage unavailable (private mode / SSR) — proceed without guard.
	}
	logger.warn(`stale chunk detected — reacting (${errorMessage(error)})`);
	onStale(error);
}

/**
 * Options for {@link guardChunkErrors}.
 */
export interface ChunkErrorGuardOptions {
	/** Reaction to a stale-chunk error. Defaults to `location.reload()`. */
	onStale?: (error: unknown) => void;
	/**
	 * Suppress repeat reactions within this window (ms), tracked via
	 * `sessionStorage`. Defaults to `10_000`.
	 */
	graceMs?: number;
	/** `sessionStorage` key for the loop-guard timestamp. Defaults to `"version-monitor:reloaded"`. */
	storageKey?: string;
	/** Also handle Vite's `vite:preloadError` when present (fast-path). Defaults to `true`. */
	useVitePreloadError?: boolean;
	/** Override the "is this a chunk-load error?" matcher. Defaults to {@link isChunkLoadError}. */
	isChunkError?: (error: unknown) => boolean;
	/** `@marianmeres/clog`-compatible logger. Defaults to a no-op. */
	logger?: Logger;
}

/**
 * Installs window listeners that catch stale-chunk load errors and react once
 * (default: reload). This is the **reactive** vector — the safety net for a user
 * who triggers a lazy `import()` of a chunk that a deploy has removed.
 *
 * Listens to both `unhandledrejection` and `error` (the latter catches some
 * `<script>` / module-preload failures), plus Vite's `vite:preloadError` as an
 * optional fast-path. The `error` channel is noisy, so reactions are gated by a
 * strict matcher and the `sessionStorage` loop-guard. Off-browser this is a
 * no-op returning a no-op teardown.
 *
 * @param options - See {@link ChunkErrorGuardOptions}.
 * @returns A teardown function that removes the installed listeners.
 *
 * @example
 * ```ts
 * const teardown = guardChunkErrors();
 * // ... on unmount
 * teardown();
 * ```
 */
export function guardChunkErrors(
	options: ChunkErrorGuardOptions = {},
): () => void {
	const onStale = options.onStale ?? ((): void => globalThis.location.reload());
	const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
	const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
	const useVitePreloadError = options.useVitePreloadError ?? true;
	const isChunkError = options.isChunkError ?? isChunkLoadError;
	const logger = options.logger ?? NOOP_LOGGER;

	if (!isBrowser()) return (): void => {};

	const react = (error: unknown): void =>
		reactOnce(error, storageKey, graceMs, onStale, logger);

	const onRejection = (event: PromiseRejectionEvent): void => {
		if (isChunkError(event.reason)) react(event.reason);
	};
	const onError = (event: ErrorEvent): void => {
		const payload = event.error ?? event.message;
		if (isChunkError(payload)) react(payload);
	};
	const onVitePreload = (event: Event): void => {
		// vite:preloadError is by definition a preload failure — react directly.
		react((event as CustomEvent).detail ?? event);
	};

	addEventListener("unhandledrejection", onRejection);
	addEventListener("error", onError);
	if (useVitePreloadError) {
		addEventListener("vite:preloadError", onVitePreload as EventListener);
	}

	return (): void => {
		removeEventListener("unhandledrejection", onRejection);
		removeEventListener("error", onError);
		if (useVitePreloadError) {
			removeEventListener("vite:preloadError", onVitePreload as EventListener);
		}
	};
}

/**
 * Options for {@link lazyImport}.
 */
export interface LazyImportOptions {
	/** Re-attempt the import before giving up. Defaults to `1`. */
	retries?: number;
	/** Delay between retries, in ms. Defaults to `300`. */
	retryDelayMs?: number;
	/** Reaction when retries are exhausted on a stale-chunk error. Defaults to `location.reload()`. */
	onStale?: (error: unknown) => void;
	/** Loop-guard window (ms) shared with {@link guardChunkErrors}. Defaults to `10_000`. */
	graceMs?: number;
	/** `sessionStorage` key for the loop-guard timestamp. Defaults to `"version-monitor:reloaded"`. */
	storageKey?: string;
}

/**
 * Wraps a dynamic `import()` with retry + reload-once-on-stale. On a transient
 * chunk-load error it retries (`retries` times, `retryDelayMs` apart); when
 * retries are exhausted it reacts once (default: reload, loop-guarded like
 * {@link guardChunkErrors}) and re-throws so the caller can still handle the
 * failure. Non-chunk errors are re-thrown immediately.
 *
 * @typeParam T - The module's shape.
 * @param factory - The `() => import("...")` thunk.
 * @param options - See {@link LazyImportOptions}.
 * @returns The resolved module.
 *
 * @example
 * ```ts
 * const mod = await lazyImport(() => import("./Heavy.js"));
 * ```
 */
export function lazyImport<T>(
	factory: () => Promise<T>,
	options: LazyImportOptions = {},
): Promise<T> {
	const retries = options.retries ?? 1;
	const retryDelayMs = options.retryDelayMs ?? 300;
	const onStale = options.onStale ?? ((): void => globalThis.location.reload());
	const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
	const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;

	const attempt = async (remaining: number): Promise<T> => {
		try {
			return await factory();
		} catch (error) {
			if (isChunkLoadError(error)) {
				if (remaining > 0) {
					await delay(retryDelayMs);
					return attempt(remaining - 1);
				}
				if (isBrowser()) {
					reactOnce(error, storageKey, graceMs, onStale, NOOP_LOGGER);
				}
			}
			throw error;
		}
	};

	return attempt(retries);
}

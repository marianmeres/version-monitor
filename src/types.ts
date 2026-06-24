import type { Logger } from "@marianmeres/clog";

export type { Logger };

/**
 * Disposable unsubscriber returned by {@link VersionMonitor.subscribe}.
 *
 * Structurally identical to the unsubscriber returned by `@marianmeres/store`
 * (which backs the reactive status). Calling it stops the subscription; it is
 * idempotent and also responds to `Symbol.dispose`, so it can be used with a
 * `using` declaration (TypeScript ES2024 explicit resource management).
 */
export interface Unsubscriber {
	/** Stop the subscription. Idempotent — calling more than once is a no-op. */
	(): void;
	/** Disposes the subscription when used with a `using` declaration. */
	[Symbol.dispose](): void;
}

/**
 * Reads the live version string out of a poll response. Async-capable.
 *
 * Return a non-empty string for the version, or `null` when the response
 * carries no readable version (a soft miss — leaves `latest` unchanged and is
 * not counted as a failed check). Throwing rejects the check and increments
 * `errorCount`. See {@link fromJson}, {@link fromHeader}, {@link fromText}.
 */
export type VersionExtractor = (
	response: Response,
) => string | null | Promise<string | null>;

/**
 * Decides whether `latest` constitutes an update over `current`. `true` ⇒ an
 * update is available.
 *
 * Must **not** throw inside the monitor: a comparator that throws is treated as
 * "no update" and logged, never as a failed check. The shipped {@link differs}
 * and {@link semverNewer} are non-throwing.
 */
export type VersionComparator = (current: string, latest: string) => boolean;

/**
 * Injectable fetch implementation used to poll the version endpoint. The
 * default calls the global `fetch`; tests inject a deterministic stub and apps
 * can route through their own instrumented fetch.
 *
 * `init` carries the monitor's defaults (`method: "GET"`, `cache: "no-store"`,
 * the timeout `signal`) plus any `headers` / `credentials` from the options. The
 * implementation **must** honor `signal` for abort/timeout handling.
 */
export type Fetcher = (
	input: string,
	init: RequestInit & { signal: AbortSignal },
) => Promise<Response>;

/**
 * Poll interval, in milliseconds: either a fixed `number`, or a function of the
 * previous interval and the just-completed {@link VersionStatus} (for backoff).
 *
 * @example
 * ```ts
 * // Exponential backoff on consecutive failures, capped at 5 minutes.
 * const interval: Interval = (prev, status) =>
 *   status.errorCount ? Math.min(prev * 2, 300_000) : 60_000;
 * ```
 */
export type Interval =
	| number
	| ((previous: number, status: VersionStatus) => number);

/**
 * Payload passed to {@link VersionMonitorOptions.onUpdateAvailable} when an
 * update is first detected.
 */
export interface UpdateAvailableInfo {
	/** The baked version this build runs as. */
	current: string;
	/** The newer version reported by the endpoint. */
	latest: string;
	/** The full status snapshot at the moment the update was detected. */
	status: VersionStatus;
}

/**
 * The monitor's reactive state. Subscribers receive a fresh `VersionStatus`
 * immediately on subscribe (Svelte-store contract) and on every subsequent
 * change.
 */
export interface VersionStatus {
	/** `true` while the poll loop is active. Flips on `start()` / `stop()`. */
	running: boolean;
	/** Version this running build was created as (the baked constant). `null` until set. */
	current: string | null;
	/** Most recent version reported by the endpoint. `null` until the first success. */
	latest: string | null;
	/**
	 * `true` once `compare(current, latest)` reports an update. **Latches** —
	 * stays `true` until reload/`destroy()` — so an endpoint flap can't
	 * un-prompt the user. Paired with `stopOnUpdate`.
	 */
	updateAvailable: boolean;
	/** `true` while a check is in flight. */
	checking: boolean;
	/** Error from the most recent failed check, else `null`. */
	lastError: unknown;
	/** `Date.now()` of the last completed check (success or fail) or `setLatest()`, or `null`. */
	lastCheckedAt: number | null;
	/** Consecutive failed checks; feeds optional backoff. Resets to `0` on success. */
	errorCount: number;
}

/**
 * Options accepted by {@link createVersionMonitor}. All fields are optional —
 * the defaults are tuned for a typical SPA update prompt.
 */
export interface VersionMonitorOptions {
	/**
	 * Version this build runs as. Optional here; can be set later via
	 * `setCurrent()`. The library never reads it from anywhere — the consumer
	 * supplies it (recommended convention: `window.APP_CONFIG.APP_VERSION`, a
	 * bundler `define`, `import.meta.env`, a `<meta>` tag, etc.).
	 */
	current?: string;
	/** Manifest URL, or a lazy getter (re-read on every check). Defaults to `"/version.json"`. */
	url?: string | (() => string);
	/** How to read the version from the response. Defaults to `fromJson("version")`. */
	extract?: VersionExtractor;
	/** Update decision. Defaults to `differs` (any difference is an update). */
	compare?: VersionComparator;
	/** Delay BETWEEN completed checks, in ms (or a backoff fn). Defaults to `60_000`. */
	interval?: Interval;
	/** Per-check timeout in ms. Defaults to `10_000`. */
	timeout?: number;

	/**
	 * Extra request headers for the check. Static, or a getter invoked per check
	 * so rotating tokens stay fresh. For more involved auth, inject a custom
	 * `fetcher` instead.
	 */
	headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
	/** Credentials mode for the check. Use `"include"` for a cookie-auth endpoint. */
	credentials?: RequestCredentials;

	/** Re-check on `visibilitychange` → visible. Defaults to `true`. */
	checkOnVisible?: boolean;
	/** Re-check on window `focus`. Defaults to `false`. */
	checkOnFocus?: boolean;
	/** Re-check on `navigator` coming back online. Defaults to `true`. */
	checkOnOnline?: boolean;
	/** Pause the interval loop while `document.hidden`. Defaults to `true`. */
	pauseWhenHidden?: boolean;

	/** Begin polling immediately on construction. Defaults to `false`. */
	autoStart?: boolean;
	/** Stop the loop once an update is detected. Defaults to `true`. */
	stopOnUpdate?: boolean;
	/** Append a cache-busting query param to the request URL. Defaults to `true`. */
	cacheBust?: boolean;

	/**
	 * Fired exactly once, when `updateAvailable` transitions `false` → `true`.
	 * The popup/reload hook.
	 */
	onUpdateAvailable?: (info: UpdateAvailableInfo) => void;

	/** Inject a custom fetch (e.g. an instrumented `fetchOrThrow`). Defaults to global `fetch`. */
	fetcher?: Fetcher;
	/** `@marianmeres/clog`-compatible logger. Defaults to a no-op. */
	logger?: Logger;
}

/**
 * Reactive version monitor returned by {@link createVersionMonitor}.
 */
export interface VersionMonitor {
	/**
	 * Subscribe to status changes. The callback is invoked **immediately** with
	 * the current status (Svelte-store contract), and again on every change. The
	 * returned unsubscriber is idempotent and supports `Symbol.dispose`.
	 */
	subscribe(cb: (status: VersionStatus) => void): Unsubscriber;
	/** Returns the current status snapshot. */
	get(): VersionStatus;
	/** Imperative getter for the `running` flag. Equivalent to `get().running`. */
	isRunning(): boolean;
	/**
	 * Set/replace the baked version after construction (e.g. read
	 * `window.APP_CONFIG` on mount). Re-evaluates against any already-known
	 * `latest` immediately, so a late `setCurrent()` doesn't wait a full interval
	 * to detect an update. Returns the instance for chaining.
	 */
	setCurrent(version: string): VersionMonitor;
	/**
	 * Feed an externally-observed deployed version, running the same
	 * compare → latch → notify path as the poll loop but **without** issuing a
	 * request. Use this to drive the monitor from a version signal you already
	 * receive elsewhere — an `x-version` header on a sibling
	 * `@marianmeres/connection-monitor` probe, an SSE/WebSocket push, a `<meta>`
	 * refresh — instead of the built-in poll. In a purely externally-fed setup,
	 * don't call `start()`. Returns the instance for chaining.
	 */
	setLatest(version: string): VersionMonitor;
	/**
	 * Start (or restart) the loop and attach lifecycle listeners. Fires an
	 * immediate check. No-op if already running. Returns the instance.
	 */
	start(): VersionMonitor;
	/**
	 * Stop the loop and detach listeners. Aborts any in-flight check and
	 * publishes `running: false`. No-op if already stopped. Returns the instance.
	 */
	stop(): VersionMonitor;
	/**
	 * Run a single check immediately, outside the cadence ("check now"). Works
	 * even after `stopOnUpdate` has stopped the loop. Reentrancy-guarded: a call
	 * while a check is in flight returns the in-flight promise. Resolves with the
	 * resulting status.
	 */
	check(): Promise<VersionStatus>;
	/** Stop, detach everything, and release resources. */
	destroy(): void;
}

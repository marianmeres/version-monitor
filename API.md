# API

All exports come from the single entry point `@marianmeres/version-monitor`
(`src/mod.ts`). The package is runtime-only and browser-safe; every
DOM-dependent feature no-ops outside a browser.

## Functions

### `createVersionMonitor(options?)`

Creates a reactive version monitor that polls a manifest and signals when the
deployed app has changed underneath the running client.

**Parameters:**

- `options` ([VersionMonitorOptions](#versionmonitoroptions), optional) — all
  fields optional; see the type for every default.

**Returns:** [VersionMonitor](#versionmonitor)

**Example:**

```typescript
const vm = createVersionMonitor({
	current: window.APP_CONFIG?.APP_VERSION,
	url: "/version.json",
	onUpdateAvailable: ({ latest }) => {
		if (confirm(`New version ${latest} available. Reload now?`)) {
			location.reload();
		}
	},
}).start();
```

**Behavior notes:**

- **Polling** is built on `@marianmeres/ticker`'s `createDelayedWorkerTicker`
  (delay _between_ completed checks, never overlapping). `start()` fires an
  immediate check.
- **`updateAvailable` latches.** Once an update is detected it stays `true` until
  reload/`destroy()`; `onUpdateAvailable` fires exactly once, on the
  `false → true` transition.
- **`check()` and the poll loop share one in-flight guard** — a manual `check()`
  during a scheduled poll (or vice versa) returns the in-flight promise instead
  of issuing a second request.
- **Errors are signal, not failure.** A failed check increments `errorCount`,
  records `lastError`, and keeps the loop alive. A comparator that throws is
  treated as "no update" (logged), never as a failed check.
- **No `current`** → checks still populate `latest` but never flag an update
  (logged once). `setCurrent()` enables comparison and re-evaluates immediately
  against any already-known `latest`.
- **Backoff:** pass a function `interval` reading `status.errorCount`, e.g.
  `(prev, s) => s.errorCount ? Math.min(prev * 2, 300_000) : 60_000`.

---

### `fromJson(key?)`

Extractor for a JSON manifest such as `{ "version": "1.2.3" }`.

**Parameters:**

- `key` (string, optional) — JSON property holding the version. Default:
  `"version"`.

**Returns:** [VersionExtractor](#versionextractor) — the value at `key` coerced
to a string, or `null` if absent. Rejects on a non-JSON response.

**Example:**

```typescript
createVersionMonitor({ url: "/version.json", extract: fromJson("version") });
```

---

### `fromHeader(name?)`

Extractor that reads the version from a response header (e.g. a health endpoint).
The header is read regardless of HTTP status.

**Parameters:**

- `name` (string, optional) — header name. Default: `"x-version"`.

**Returns:** [VersionExtractor](#versionextractor) — the header value, or `null`
if absent.

**Example:**

```typescript
createVersionMonitor({ url: "/health", extract: fromHeader("x-version") });
```

---

### `fromText()`

Extractor for a plain-text manifest; trims surrounding whitespace, treats an
empty body as `null`.

**Returns:** [VersionExtractor](#versionextractor)

**Example:**

```typescript
createVersionMonitor({ url: "/version.txt", extract: fromText() });
```

---

### `guardChunkErrors(options?)`

Installs window listeners that catch stale-chunk load errors and react once
(default: `location.reload()`). The **reactive** vector. Listens to
`unhandledrejection` and `error`, plus Vite's `vite:preloadError` as an optional
fast-path. Off-browser it is a no-op returning a no-op teardown.

**Parameters:**

- `options` ([ChunkErrorGuardOptions](#chunkerrorguardoptions), optional)

**Returns:** `() => void` — teardown that removes the listeners.

**Example:**

```typescript
const teardown = guardChunkErrors({ graceMs: 10_000 });
// ... on unmount
teardown();
```

Reactions are **loop-guarded**: a timestamp in `sessionStorage` suppresses repeat
reactions within `graceMs`, so a genuinely-missing chunk can't infinite-reload.

---

### `lazyImport(factory, options?)`

Wraps a dynamic `import()` with retry + reload-once-on-stale. On a transient
chunk-load error it retries; when retries are exhausted it reacts once
(loop-guarded, like `guardChunkErrors`) and re-throws. Non-chunk errors re-throw
immediately.

**Parameters:**

- `factory` (`() => Promise<T>`) — the `() => import("...")` thunk.
- `options` ([LazyImportOptions](#lazyimportoptions), optional)

**Returns:** `Promise<T>` — the resolved module.

**Example:**

```typescript
const mod = await lazyImport(() => import("./Heavy.js"), { retries: 2 });
```

---

### `isChunkLoadError(error)`

Cross-browser matcher for stale-chunk / dynamic-import load errors. Accepts an
`Error`, a `PromiseRejectionEvent`, an `ErrorEvent`, or a raw message string.
Exported for custom handlers.

**Parameters:**

- `error` (unknown)

**Returns:** `boolean`

Matches the Chromium (`Failed to fetch dynamically imported module`), WebKit
(`error loading dynamically imported module`), and Firefox
(`Importing a module script failed`) messages.

---

### `isBrowser()`

**Returns:** `boolean` — `true` when running in a real browser (checks `window`,
`document`, and `globalThis === window`). All DOM-dependent features gate on this.

---

## Constants

### `differs`

`VersionComparator` — the default comparator. `true` for any difference,
direction-agnostic (so it also reloads on rollback to stay in lockstep with the
live API).

### `semverNewer`

`VersionComparator` — opt-in. `true` only when `latest` is strictly newer than
`current` by semver precedence (via `@marianmeres/semver`). Non-throwing:
unparseable input falls back to `differs` semantics.

```typescript
createVersionMonitor({ compare: semverNewer });
```

---

## Types

### `VersionStatus`

The reactive state. Subscribers receive a fresh value immediately on subscribe
and on every change.

```typescript
interface VersionStatus {
	running: boolean; // true while the poll loop is active
	current: string | null; // baked build version; null until set
	latest: string | null; // most recent version from the endpoint
	updateAvailable: boolean; // latches true once an update is detected
	checking: boolean; // true while a check is in flight
	lastError: unknown; // error from the last failed check, else null
	lastCheckedAt: number | null; // Date.now() of the last completed check
	errorCount: number; // consecutive failures; resets to 0 on success
}
```

### `VersionMonitorOptions`

```typescript
interface VersionMonitorOptions {
	current?: string; // baked version; or set later via setCurrent()
	url?: string | (() => string); // default "/version.json"
	extract?: VersionExtractor; // default fromJson("version")
	compare?: VersionComparator; // default differs
	interval?: Interval; // default 60_000 ms
	timeout?: number; // default 10_000 ms
	headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
	credentials?: RequestCredentials; // e.g. "include" for cookie auth
	checkOnVisible?: boolean; // default true
	checkOnFocus?: boolean; // default false
	checkOnOnline?: boolean; // default true
	pauseWhenHidden?: boolean; // default true
	autoStart?: boolean; // default false
	stopOnUpdate?: boolean; // default true
	cacheBust?: boolean; // default true
	onUpdateAvailable?: (info: UpdateAvailableInfo) => void;
	fetcher?: Fetcher; // default global fetch
	logger?: Logger; // default no-op
}
```

Resolving `current`: the library never reads it on its own — supply it via the
`current` option or `setCurrent()`. The recommended convention is
`window.APP_CONFIG.APP_VERSION`.

### `VersionMonitor`

```typescript
interface VersionMonitor {
	subscribe(cb: (status: VersionStatus) => void): Unsubscriber;
	get(): VersionStatus;
	isRunning(): boolean;
	setCurrent(version: string): VersionMonitor;
	setLatest(version: string): VersionMonitor;
	start(): VersionMonitor;
	stop(): VersionMonitor;
	check(): Promise<VersionStatus>;
	destroy(): void;
}
```

- `subscribe` — Svelte-store contract: immediate emit + on every change. The
  returned [Unsubscriber](#unsubscriber) is idempotent and `Symbol.dispose`-able.
- `setCurrent` / `setLatest` — set the two inputs to the comparison: `current`
  (this build) and `latest` (deployed). Both re-run the compare → latch → notify
  path immediately. `setLatest` feeds an externally-observed version **without
  polling** — see [External version source](#external-version-source).
- `start` / `stop` — chainable; attach/detach DOM lifecycle listeners. `start()`
  fires an immediate check; `stop()` aborts any in-flight check.
- `check` — one-shot check outside the cadence; works even after `stopOnUpdate`
  has stopped the loop; reentrancy-guarded.
- `destroy` — stops and releases resources.

#### External version source

The built-in poll is just one way to fill `latest`. If you already receive the
deployed version elsewhere — an `x-version` header on a sibling
`@marianmeres/connection-monitor` `/ping` probe, an SSE/WebSocket push, a `<meta>`
refresh — feed it with `setLatest()` and don't call `start()`. You keep the latch,
the fires-once `onUpdateAvailable`, and the reactive store, with no second request.

```typescript
import { createConnectionMonitor } from "@marianmeres/connection-monitor";
import { createVersionMonitor } from "@marianmeres/version-monitor";

const vm = createVersionMonitor({
	current: window.APP_CONFIG?.APP_VERSION,
	onUpdateAvailable: ({ latest }) =>
		confirm(`Update to ${latest}?`) && location.reload(),
}); // no .start()

createConnectionMonitor({
	url: "/ping",
	fetcher: async (input, init) => {
		const res = await fetch(input, init);
		const v = res.headers.get("x-version");
		if (v) vm.setLatest(v);
		return res; // connection-monitor only times it
	},
}).start();
```

Read the header synchronously (no `await res.text()` — it would skew the latency
measurement). The latch dedups repeated probes; `stopOnUpdate` is a no-op in this
mode (it can't stop your external poller — the latch handles dedup).

### `VersionExtractor`

```typescript
type VersionExtractor = (
	response: Response,
) => string | null | Promise<string | null>;
```

Returns the version string, or `null` for a soft miss (leaves `latest` unchanged,
not counted as a failed check). Throwing rejects the check (`errorCount++`).

### `VersionComparator`

```typescript
type VersionComparator = (current: string, latest: string) => boolean;
```

`true` ⇒ an update is available. Must not throw inside the monitor — a throw is
treated as "no update" and logged. Shipped: [differs](#differs),
[semverNewer](#semvernewer).

### `Fetcher`

```typescript
type Fetcher = (
	input: string,
	init: RequestInit & { signal: AbortSignal },
) => Promise<Response>;
```

Injectable fetch. `init` carries the monitor's defaults (`method: "GET"`,
`cache: "no-store"`, the timeout `signal`) plus any `headers` / `credentials`.
The implementation must honor `signal`.

### `Interval`

```typescript
type Interval =
	| number
	| ((previous: number, status: VersionStatus) => number);
```

Delay between completed checks, in ms. The function form receives the previous
interval and the just-completed `VersionStatus`, enabling backoff.

### `UpdateAvailableInfo`

```typescript
interface UpdateAvailableInfo {
	current: string;
	latest: string;
	status: VersionStatus;
}
```

Payload passed to `onUpdateAvailable`.

### `Unsubscriber`

```typescript
interface Unsubscriber {
	(): void;
	[Symbol.dispose](): void;
}
```

Idempotent; supports `using` declarations (ES2024 explicit resource management).

### `ChunkErrorGuardOptions`

```typescript
interface ChunkErrorGuardOptions {
	onStale?: (error: unknown) => void; // default location.reload()
	graceMs?: number; // default 10_000
	storageKey?: string; // default "version-monitor:reloaded"
	useVitePreloadError?: boolean; // default true
	isChunkError?: (error: unknown) => boolean; // default isChunkLoadError
	logger?: Logger; // default no-op
}
```

### `LazyImportOptions`

```typescript
interface LazyImportOptions {
	retries?: number; // default 1
	retryDelayMs?: number; // default 300
	onStale?: (error: unknown) => void; // default location.reload()
	graceMs?: number; // default 10_000
	storageKey?: string; // default "version-monitor:reloaded"
}
```

### `Logger`

Re-exported from `@marianmeres/clog`. Any object with `debug` / `log` / `warn` /
`error` methods. The monitor logs only lifecycle, update, and error events; the
default is a no-op.

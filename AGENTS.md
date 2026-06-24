# Agent Reference: @marianmeres/version-monitor

## Package Overview

- **Purpose**: Detect, in a running client, that the deployed app changed
  underneath it, and signal the app to react (prompt + reload, or reload
  silently).
- **Type**: Browser runtime library (framework-agnostic).
- **Runtime**: Deno (JSR, primary) and Node.js (npm, secondary) — dual
  distribution. Browser-safe; DOM features no-op off-browser.
- **Single entry point**: `src/mod.ts`. No `./build` / filesystem export — the
  package consumes a manifest, it does not produce one.
- **Dependencies (runtime)**: `@marianmeres/ticker` (poll loop),
  `@marianmeres/store` (reactive status), `@marianmeres/semver` (`semverNewer`
  only), `@marianmeres/clog` (`Logger` + no-op default). No direct `pubsub` dep —
  the `Unsubscriber` type is defined locally and is structurally identical to
  store's.
- **Version source of truth**: the `version` field of `package.json` /
  `deno.json` (NOT a git SHA — Docker images don't ship `.git`).
- **Install**: `deno add jsr:@marianmeres/version-monitor` |
  `npm install @marianmeres/version-monitor`

## Two vectors (both in scope, complementary)

1. **Proactive** — `createVersionMonitor` polls a manifest and compares to the
   baked `current`.
2. **Reactive** — `guardChunkErrors` / `lazyImport` catch the stale dynamic
   `import()` error and reload once.

Install **both**: the monitor prompts once then stops (see latch + `stopOnUpdate`
below), so the chunk guard is the safety net for a user who dismisses the prompt
and stays on one view.

## Public API

All from `src/mod.ts`.

| Export                           | Kind                    | Summary                                                        |
| -------------------------------- | ----------------------- | -------------------------------------------------------------- |
| `createVersionMonitor(options?)` | fn → `VersionMonitor`   | The poll-based monitor.                                        |
| `fromJson(key?)`                 | fn → `VersionExtractor` | Read version from JSON body. Default key `"version"`.          |
| `fromHeader(name?)`              | fn → `VersionExtractor` | Read version from a response header. Default `"x-version"`.    |
| `fromText()`                     | fn → `VersionExtractor` | Read trimmed plain-text body.                                  |
| `differs`                        | `VersionComparator`     | Default compare; any difference (incl. rollback) is an update. |
| `semverNewer`                    | `VersionComparator`     | Opt-in; only strictly-newer by semver. Non-throwing.           |
| `guardChunkErrors(options?)`     | fn → `() => void`       | Install global stale-chunk listeners; returns teardown.        |
| `lazyImport(factory, options?)`  | fn → `Promise<T>`       | Dynamic import with retry + reload-once.                       |
| `isChunkLoadError(error)`        | fn → `boolean`          | Cross-browser chunk-error matcher.                             |
| `isBrowser()`                    | fn → `boolean`          | Local browser guard.                                           |

Types: `VersionStatus`, `VersionMonitorOptions`, `VersionMonitor`,
`VersionExtractor`, `VersionComparator`, `Fetcher`, `Interval`,
`UpdateAvailableInfo`, `Unsubscriber`, `ChunkErrorGuardOptions`,
`LazyImportOptions`, `Logger` (re-export). Full signatures + defaults in
[API.md](./API.md).

## Critical behavioral contracts

- **`current` is consumer-supplied, never read by the library.** Pass `current`
  or call `setCurrent()`. Convention: `window.APP_CONFIG.APP_VERSION`.
  `setCurrent()` re-evaluates immediately against any known `latest`.
- **Two inputs, two ways to fill them.** The monitor compares `current` and
  `latest`; the built-in poll is just one way to fill `latest`. `setLatest(version)`
  (mirror of `setCurrent`) feeds an externally-observed version through the same
  compare → latch → notify path, **without polling** — for reusing a
  connection-monitor `/ping` `x-version` header, SSE, WebSocket, etc. For
  external-only use, don't `start()`; the latch dedups repeated signals and
  `stopOnUpdate` is a no-op in that mode.
- **Manifest is the consumer's responsibility.** No build helper ships. Bump the
  `version` on every deploy you want announced — a same-version redeploy is
  invisible to the proactive vector (only the reactive one catches it).
- **`updateAvailable` latches** `true` until reload/`destroy()`.
  `onUpdateAvailable` fires exactly once (false→true). Default `stopOnUpdate:
  true` stops the loop after detection.
- **Single shared in-flight guard**: the ticker-driven tick and `check()` funnel
  through one `runCheck()` — a call while checking returns the in-flight promise.
  Preserves non-overlap when manual `check()` mixes with the cadence.
- **Comparator must not throw** inside the monitor: a throw → "no update" + warn,
  NOT a failed check. `semverNewer` validates with `normalizeSemver(.., false)`
  before calling `compareSemver` (which throws on invalid input).
- **Errors are signal**: failed check → `errorCount++`, `lastError`, loop stays
  alive. Backoff via a function `interval` reading `status.errorCount`.
- **Ticker is a scheduler only.** The monitor keeps its own
  `createStore<VersionStatus>`; the ticker's internal `DelayedTickerVal` (incl.
  the zeroed state it emits on `stop()`) is never surfaced.
- **Interval bridge**: ticker's interval fn receives ticker's tick value, but the
  public `Interval` promises `VersionStatus`. The monitor wraps the user's fn so
  it's called with `(previous, store.get())`.
- **`pauseWhenHidden` + `checkOnVisible` don't double-fire**: resuming the ticker
  fires an immediate check, so on becoming-visible only one path runs.
- **`stop()` aborts the in-flight check** with a sentinel reason (`ABORT_BY_STOP`)
  so the abort isn't miscounted as a network/timeout failure.

## File Structure

```
src/
  mod.ts             # Entry point (barrel; @module doc + examples)
  version-monitor.ts # createVersionMonitor factory (state machine, ticker wiring)
  extractors.ts      # fromJson / fromHeader / fromText
  comparators.ts     # differs / semverNewer (semverNewer → @marianmeres/semver)
  chunk-guard.ts     # guardChunkErrors / lazyImport / isChunkLoadError
  is-browser.ts      # local isBrowser (zero coupling)
  types.ts           # shared types; re-exports Logger
tests/
  version-monitor.test.ts
scripts/
  build-npm.ts       # npm dist build (uses @marianmeres/npmbuild)
deno.json            # single export, compilerOptions.lib ["deno.window","dom"]
```

## Development Commands

```bash
deno task test          # Run tests
deno task test:watch    # Watch mode
deno fmt && deno lint   # Format + lint (tabs, lineWidth 90, indentWidth 4)
deno check src/mod.ts   # Typecheck
deno doc --lint src/mod.ts  # Publish-readiness: JSDoc + explicit types + slow types
deno publish --dry-run --allow-dirty  # JSR publish dry run
deno task npm:build     # Build npm package into ./.npm-dist
deno task rp            # release (patch) + publish ; rpm = release minor + publish
```

## Conventions

- **Every exported symbol has JSDoc and an explicit return type** (required for
  `deno publish` / JSR "no slow types"). Keep it that way when editing.
- Factory pattern mirrors `@marianmeres/connection-monitor`: closure state,
  all-optional options, chainable `start()/stop()`, immediate-emit `subscribe`,
  injectable `fetcher`, local `isBrowser()`.
- DOM globals require `compilerOptions.lib: ["deno.window", "dom"]` in
  `deno.json`.

## Testing

- Framework: `Deno.test` + `@std/assert`. Drive `check()` directly with a stub
  `fetcher` returning canned `Response`s — no real timers needed.
- A `withFakeBrowser()` helper fakes `window`/`document`/`sessionStorage` to test
  the chunk-guard loop-guard (restores globals in `finally`).
- Tests that call `start()` must `stop()`/`destroy()` to clear the ticker's
  scheduled timer (Deno's leak sanitizer will flag a dangling timer otherwise).
- Coverage: comparators; extractors; no-current + `setCurrent` re-eval; match;
  mismatch→latch + callback-once; error→`errorCount` + reset; comparator-throw
  safety; shared in-flight guard; headers getter; `stopOnUpdate`; off-browser
  loop; `isChunkLoadError` table; `lazyImport` retry/rethrow/loop-guard.

## Common Patterns

```typescript
import {
	createVersionMonitor,
	fromJson,
	guardChunkErrors,
	semverNewer,
} from "@marianmeres/version-monitor";

// Proactive + reactive, prompt on update
guardChunkErrors();
const vm = createVersionMonitor({
	current: window.APP_CONFIG?.APP_VERSION,
	onUpdateAvailable: ({ latest }) =>
		confirm(`Update to ${latest}?`) && location.reload(),
}).start();

// Forward-only upgrades with exponential backoff
createVersionMonitor({
	current: APP_VERSION,
	compare: semverNewer,
	interval: (prev, s) => (s.errorCount ? Math.min(prev * 2, 300_000) : 60_000),
});

// Reactive UI without the callback
vm.subscribe((s) => {
	if (s.updateAvailable) showBanner(s.latest);
});

// Reuse an existing poll: feed the version from connection-monitor's /ping probe
// (no second request, no start()).
const vm2 = createVersionMonitor({ current: APP_VERSION, onUpdateAvailable });
createConnectionMonitor({
	url: "/ping",
	fetcher: async (input, init) => {
		const res = await fetch(input, init);
		const v = res.headers.get("x-version");
		if (v) vm2.setLatest(v); // sync header read; don't await the body
		return res;
	},
}).start();
```

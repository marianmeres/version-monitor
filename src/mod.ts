/**
 * @module
 *
 * Framework-agnostic detection that the deployed app has changed underneath a
 * running client, with a thin signal layer the app reacts to (prompt + reload,
 * or reload silently).
 *
 * Two complementary vectors, both browser-safe and tree-shakeable:
 *
 * 1. **Proactive** — {@link createVersionMonitor} polls a version manifest
 *    (`/version.json` by default) and compares it to the build's baked version.
 * 2. **Reactive** — {@link guardChunkErrors} / {@link lazyImport} catch the
 *    stale-chunk error from a lazy `import()` whose hashed chunk a deploy
 *    removed, and reload once.
 *
 * The version source of truth is the `version` field of `package.json` /
 * `deno.json` (deliberately not a git SHA — Docker images don't ship `.git`).
 * This package is runtime-only: it consumes a manifest, it does not produce one.
 *
 * @example
 * ```ts
 * import {
 *   createVersionMonitor,
 *   fromJson,
 *   guardChunkErrors,
 * } from "@marianmeres/version-monitor";
 *
 * guardChunkErrors(); // reactive net
 *
 * createVersionMonitor({
 *   current: window.APP_CONFIG?.APP_VERSION,
 *   url: "/version.json",
 *   extract: fromJson("version"),
 *   onUpdateAvailable: ({ latest }) => {
 *     if (confirm(`New version ${latest} available. Reload now?`)) {
 *       location.reload();
 *     }
 *   },
 * }).start();
 * ```
 */

export { createVersionMonitor } from "./version-monitor.ts";
export { differs, semverNewer } from "./comparators.ts";
export { fromHeader, fromJson, fromText } from "./extractors.ts";
export {
	type ChunkErrorGuardOptions,
	guardChunkErrors,
	isChunkLoadError,
	lazyImport,
	type LazyImportOptions,
} from "./chunk-guard.ts";
export { isBrowser } from "./is-browser.ts";
export type {
	Fetcher,
	Interval,
	Logger,
	Unsubscriber,
	UpdateAvailableInfo,
	VersionComparator,
	VersionExtractor,
	VersionMonitor,
	VersionMonitorOptions,
	VersionStatus,
} from "./types.ts";

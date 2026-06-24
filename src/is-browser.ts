/**
 * Detects whether the code is running in a browser environment.
 *
 * Checks for the presence of `window`, `document`, and that `globalThis ===
 * window`. This distinguishes a real browser from Node/Deno runtimes that may
 * expose partial DOM globals (e.g. a test shim). All DOM-dependent lifecycle
 * features of the monitor and the stale-chunk guard are gated behind this guard.
 *
 * Kept as a local copy (rather than imported from `@marianmeres/ticker`) for
 * zero coupling.
 *
 * @returns `true` when running in a browser, otherwise `false`.
 */
export function isBrowser(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof document !== "undefined" &&
		globalThis === (window as unknown as typeof globalThis)
	);
}

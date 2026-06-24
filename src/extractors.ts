import type { VersionExtractor } from "./types.ts";

/**
 * Reads the version from a JSON manifest, e.g. `{ "version": "1.2.3" }`.
 *
 * The value at `key` is coerced to a string; a missing key yields `null` (a
 * soft miss). The response is parsed with `response.json()`, which rejects on a
 * non-JSON / error response — that rejection becomes a failed check.
 *
 * @param key - JSON property holding the version. Defaults to `"version"`.
 * @returns A {@link VersionExtractor} for `GET /version.json`-style endpoints.
 *
 * @example
 * ```ts
 * createVersionMonitor({ url: "/version.json", extract: fromJson("version") });
 * ```
 */
export function fromJson(key: string = "version"): VersionExtractor {
	return async (response: Response): Promise<string | null> => {
		const data = await response.json() as Record<string, unknown> | null;
		const value = data?.[key];
		return value == null ? null : String(value);
	};
}

/**
 * Reads the version from a response header — useful for a health endpoint that
 * exposes the build version as a header rather than a body.
 *
 * Returns the header value, or `null` when the header is absent (a soft miss).
 * The header is read regardless of HTTP status, so a degraded endpoint still
 * reports its version.
 *
 * @param name - Header name. Defaults to `"x-version"`.
 * @returns A {@link VersionExtractor} that reads `response.headers.get(name)`.
 *
 * @example
 * ```ts
 * createVersionMonitor({ url: "/health", extract: fromHeader("x-version") });
 * ```
 */
export function fromHeader(name: string = "x-version"): VersionExtractor {
	return (response: Response): string | null => response.headers.get(name);
}

/**
 * Reads the version from a plain-text response, trimming surrounding
 * whitespace. An empty body yields `null` (a soft miss).
 *
 * @returns A {@link VersionExtractor} for `GET /version.txt`-style endpoints.
 *
 * @example
 * ```ts
 * createVersionMonitor({ url: "/version.txt", extract: fromText() });
 * ```
 */
export function fromText(): VersionExtractor {
	return async (response: Response): Promise<string | null> => {
		const text = (await response.text()).trim();
		return text === "" ? null : text;
	};
}

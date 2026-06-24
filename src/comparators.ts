import { compareSemver, normalizeSemver } from "@marianmeres/semver";
import type { VersionComparator } from "./types.ts";

/**
 * Default comparator: any difference is an update. Direction-agnostic, so it
 * also catches rollbacks — a client running a newer build than the server
 * should still reload to stay in lockstep with the live API.
 *
 * @param current - The baked version this build runs as.
 * @param latest - The version reported by the endpoint.
 * @returns `true` when the two strings differ.
 */
export const differs: VersionComparator = (
	current: string,
	latest: string,
): boolean => current !== latest;

/**
 * Optional comparator: an update only when `latest` is strictly newer than
 * `current` by semver precedence (via `@marianmeres/semver`).
 *
 * Non-throwing by design: `compareSemver` throws on unparseable input, so if
 * either side is not valid semver this falls back to {@link differs} semantics
 * rather than rejecting the check.
 *
 * @param current - The baked version this build runs as.
 * @param latest - The version reported by the endpoint.
 * @returns `true` when `latest` is strictly newer than `current` (or, for
 * unparseable input, when the two strings differ).
 */
export const semverNewer: VersionComparator = (
	current: string,
	latest: string,
): boolean => {
	if (
		normalizeSemver(current, false) === undefined ||
		normalizeSemver(latest, false) === undefined
	) {
		return current !== latest;
	}
	return compareSemver(latest, current) > 0;
};

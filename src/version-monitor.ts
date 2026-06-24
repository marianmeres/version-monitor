import { createNoopClog, type Logger } from "@marianmeres/clog";
import { createStore, type StoreLike } from "@marianmeres/store";
import {
	createDelayedWorkerTicker,
	type DelayedWorkerTicker,
	type Interval as TickerInterval,
} from "@marianmeres/ticker";

import { differs } from "./comparators.ts";
import { fromJson } from "./extractors.ts";
import { isBrowser } from "./is-browser.ts";
import type {
	Fetcher,
	Interval,
	Unsubscriber,
	VersionComparator,
	VersionExtractor,
	VersionMonitor,
	VersionMonitorOptions,
	VersionStatus,
} from "./types.ts";

const LOGGER_NS = "version-monitor";

/**
 * Sentinel abort reason used when `stop()` aborts an in-flight check, so its
 * rejection is recognized as deliberate and not counted as a network/timeout
 * failure.
 */
const ABORT_BY_STOP: unique symbol = Symbol("version-monitor:stop");

/** Default fetcher — a thin pass-through to the global `fetch`. */
const defaultFetcher: Fetcher = (
	input: string,
	init: RequestInit & { signal: AbortSignal },
): Promise<Response> => fetch(input, init);

/** Best-effort message string from an arbitrary error. */
function errorMsg(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Creates a reactive version monitor: it polls a version manifest and signals
 * when the deployed app has changed underneath the running client.
 *
 * The returned monitor exposes a Svelte-store-compatible `subscribe` API (the
 * callback fires immediately with the current {@link VersionStatus} and again
 * on every change), plus a one-shot `onUpdateAvailable` callback. Polling is
 * built on `@marianmeres/ticker` (non-overlapping, backoff-capable) and the
 * status is backed by `@marianmeres/store`. All DOM-dependent lifecycle
 * triggers no-op outside a browser, so the module imports cleanly in SSR/Deno.
 *
 * @param options - See {@link VersionMonitorOptions}. All fields are optional.
 * @returns A {@link VersionMonitor} instance.
 *
 * @example
 * ```ts
 * const vm = createVersionMonitor({
 *   current: window.APP_CONFIG?.APP_VERSION,
 *   url: "/version.json",
 *   onUpdateAvailable: ({ latest }) => {
 *     if (confirm(`New version ${latest} available. Reload now?`)) {
 *       location.reload();
 *     }
 *   },
 * }).start();
 * ```
 */
export function createVersionMonitor(
	options: VersionMonitorOptions = {},
): VersionMonitor {
	const urlOption = options.url;
	const staticUrl = typeof urlOption === "string" ? urlOption : "/version.json";
	const getUrl: () => string = typeof urlOption === "function"
		? urlOption
		: (): string => staticUrl;
	const extract: VersionExtractor = options.extract ?? fromJson("version");
	const compare: VersionComparator = options.compare ?? differs;
	const interval: Interval = options.interval ?? 60_000;
	const timeout = options.timeout ?? 10_000;
	const checkOnVisible = options.checkOnVisible ?? true;
	const checkOnFocus = options.checkOnFocus ?? false;
	const checkOnOnline = options.checkOnOnline ?? true;
	const pauseWhenHidden = options.pauseWhenHidden ?? true;
	const autoStart = options.autoStart ?? false;
	const stopOnUpdate = options.stopOnUpdate ?? true;
	const cacheBust = options.cacheBust ?? true;
	const credentials = options.credentials;
	const headersOption = options.headers;
	const onUpdateAvailable = options.onUpdateAvailable;
	const fetcher: Fetcher = options.fetcher ?? defaultFetcher;
	const logger: Logger = options.logger ?? createNoopClog(LOGGER_NS);

	const store: StoreLike<VersionStatus> = createStore<VersionStatus>({
		running: false,
		current: options.current ?? null,
		latest: null,
		updateAvailable: false,
		checking: false,
		lastError: null,
		lastCheckedAt: null,
		errorCount: 0,
	}, {
		onError: (err: Error): void => logger.error(`subscriber error: ${errorMsg(err)}`),
	});

	let warnedNoCurrent = false;
	let inFlight: Promise<VersionStatus> | null = null;
	let currentController: AbortController | null = null;
	let pausedByVisibility = false;
	let visibilityHandler: (() => void) | null = null;
	let focusHandler: (() => void) | null = null;
	let onlineHandler: (() => void) | null = null;

	function patch(next: Partial<VersionStatus>): void {
		store.set({ ...store.get(), ...next });
	}

	/** Compare current vs latest and, on a first detected update, latch + notify. */
	function evaluateUpdate(): void {
		const s = store.get();
		if (s.updateAvailable) return; // latched — notify only once
		if (s.current == null) {
			if (!warnedNoCurrent) {
				logger.warn(
					"no `current` version set — comparison skipped (pass `current` or call setCurrent())",
				);
				warnedNoCurrent = true;
			}
			return;
		}
		if (s.latest == null) return;

		let isUpdate = false;
		try {
			isUpdate = compare(s.current, s.latest);
		} catch (err) {
			logger.warn(`comparator threw — treating as no update: ${errorMsg(err)}`);
			return;
		}
		if (!isUpdate) return;

		patch({ updateAvailable: true });
		logger.log(`update available: ${s.current} -> ${s.latest}`);
		try {
			onUpdateAvailable?.({
				current: s.current,
				latest: s.latest,
				status: store.get(),
			});
		} catch (err) {
			logger.error(`onUpdateAvailable callback threw: ${errorMsg(err)}`);
		}
		if (stopOnUpdate) monitor.stop();
	}

	/** A single version check. Never throws — failures land in the status. */
	async function doCheck(): Promise<VersionStatus> {
		patch({ checking: true });

		const controller = new AbortController();
		currentController = controller;
		const timeoutId = setTimeout((): void => controller.abort(), timeout);

		try {
			let url = getUrl();
			if (cacheBust) {
				url += (url.includes("?") ? "&" : "?") + "_=" + Date.now();
			}

			const headers = typeof headersOption === "function"
				? await headersOption()
				: headersOption;

			const init: RequestInit & { signal: AbortSignal } = {
				method: "GET",
				cache: "no-store",
				signal: controller.signal,
			};
			if (headers !== undefined) init.headers = headers;
			if (credentials !== undefined) init.credentials = credentials;

			const response = await fetcher(url, init);
			const latest = await extract(response);

			// stop() may have landed during the (signal-agnostic) extract await —
			// don't mutate/latch/notify on a deliberately stopped monitor.
			if (controller.signal.reason === ABORT_BY_STOP) {
				patch({ checking: false });
				return store.get();
			}

			patch({
				checking: false,
				lastError: null,
				lastCheckedAt: Date.now(),
				errorCount: 0,
				...(latest != null ? { latest } : {}),
			});
			evaluateUpdate();
			return store.get();
		} catch (error) {
			if (controller.signal.reason === ABORT_BY_STOP) {
				patch({ checking: false }); // deliberate stop — not a failure
				return store.get();
			}
			logger.warn(`version check failed: ${errorMsg(error)}`);
			patch({
				checking: false,
				lastError: error,
				lastCheckedAt: Date.now(),
				errorCount: store.get().errorCount + 1,
			});
			return store.get();
		} finally {
			clearTimeout(timeoutId);
			if (currentController === controller) currentController = null;
		}
	}

	/** Single shared in-flight guard for both ticker-driven and manual checks. */
	function runCheck(): Promise<VersionStatus> {
		if (inFlight) return inFlight;
		inFlight = doCheck().finally((): void => {
			inFlight = null;
		});
		return inFlight;
	}

	// Bridge: ticker's interval fn receives ITS internal tick value, but the
	// public Interval contract promises VersionStatus — so close over our store.
	const tickerInterval: TickerInterval = typeof interval === "function"
		? (previous: number): number => interval(previous, store.get())
		: interval;

	const ticker: DelayedWorkerTicker = createDelayedWorkerTicker(
		(): Promise<VersionStatus> => runCheck(),
		tickerInterval,
		{
			onError: (err: unknown): void =>
				logger.error(`ticker error: ${errorMsg(err)}`),
		},
	);

	function triggerCheck(): void {
		void runCheck(); // lifecycle triggers fire-and-forget
	}

	function attachListeners(): void {
		if (!isBrowser()) return;

		if (pauseWhenHidden || checkOnVisible) {
			visibilityHandler = (): void => {
				if (document.hidden) {
					if (pauseWhenHidden && ticker.isStarted()) {
						pausedByVisibility = true;
						ticker.stop();
					}
				} else if (pausedByVisibility) {
					// Resume: ticker.start() fires an immediate check, so do NOT
					// also fire checkOnVisible here (avoid the double-fire).
					pausedByVisibility = false;
					ticker.start();
				} else if (checkOnVisible) {
					triggerCheck();
				}
			};
			document.addEventListener("visibilitychange", visibilityHandler);
		}

		if (checkOnFocus) {
			focusHandler = (): void => triggerCheck();
			addEventListener("focus", focusHandler);
		}

		if (checkOnOnline) {
			onlineHandler = (): void => triggerCheck();
			addEventListener("online", onlineHandler);
		}
	}

	function detachListeners(): void {
		if (visibilityHandler) {
			document.removeEventListener("visibilitychange", visibilityHandler);
			visibilityHandler = null;
		}
		if (focusHandler) {
			removeEventListener("focus", focusHandler);
			focusHandler = null;
		}
		if (onlineHandler) {
			removeEventListener("online", onlineHandler);
			onlineHandler = null;
		}
		pausedByVisibility = false;
	}

	const monitor: VersionMonitor = {
		subscribe(cb: (status: VersionStatus) => void): Unsubscriber {
			return store.subscribe(cb);
		},
		get(): VersionStatus {
			return store.get();
		},
		isRunning(): boolean {
			return store.get().running;
		},
		setCurrent(version: string): VersionMonitor {
			patch({ current: version });
			warnedNoCurrent = false;
			evaluateUpdate(); // re-check against any already-known `latest`
			return monitor;
		},
		setLatest(version: string): VersionMonitor {
			// External version signal — same compare path as the poll, no request.
			patch({ latest: version, lastCheckedAt: Date.now() });
			evaluateUpdate();
			return monitor;
		},
		start(): VersionMonitor {
			if (store.get().running) return monitor;
			logger.log(
				`monitor started (interval=${
					typeof interval === "number" ? `${interval}ms` : "dynamic"
				})`,
			);
			attachListeners();
			patch({ running: true });
			ticker.start(); // fires an immediate check
			return monitor;
		},
		stop(): VersionMonitor {
			if (!store.get().running) return monitor;
			ticker.stop();
			currentController?.abort(ABORT_BY_STOP);
			detachListeners();
			patch({ running: false, checking: false });
			logger.log("monitor stopped");
			return monitor;
		},
		check(): Promise<VersionStatus> {
			return runCheck();
		},
		destroy(): void {
			monitor.stop();
		},
	};

	if (autoStart) monitor.start();
	return monitor;
}

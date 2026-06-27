import { assert, assertEquals, assertRejects } from "@std/assert";
import {
	createVersionMonitor,
	differs,
	fromHeader,
	fromJson,
	fromText,
	guardChunkErrors,
	isChunkLoadError,
	lazyImport,
	semverNewer,
} from "../src/mod.ts";

/** Canned JSON version response. */
function resp(version: string): Promise<Response> {
	return Promise.resolve(new Response(JSON.stringify({ version })));
}

/**
 * Runs `fn` with `window` / `document` / `sessionStorage` faked so `isBrowser()`
 * returns `true`, then restores the originals. Async-safe.
 */
async function withFakeBrowser(fn: () => Promise<void>): Promise<void> {
	const keys = ["window", "document", "sessionStorage"] as const;
	const saved = keys.map((k) => Object.getOwnPropertyDescriptor(globalThis, k));
	const mem = new Map<string, string>();
	Object.defineProperty(globalThis, "window", {
		value: globalThis,
		configurable: true,
		writable: true,
	});
	Object.defineProperty(globalThis, "document", {
		value: { hidden: false, addEventListener() {}, removeEventListener() {} },
		configurable: true,
		writable: true,
	});
	Object.defineProperty(globalThis, "sessionStorage", {
		value: {
			getItem: (k: string): string | null => mem.has(k) ? mem.get(k)! : null,
			setItem: (k: string, v: string): void => void mem.set(k, v),
			removeItem: (k: string): void => void mem.delete(k),
		},
		configurable: true,
		writable: true,
	});
	try {
		await fn();
	} finally {
		keys.forEach((k, i) => {
			const d = saved[i];
			if (d) Object.defineProperty(globalThis, k, d);
			else delete (globalThis as Record<string, unknown>)[k];
		});
	}
}

// --- comparators -----------------------------------------------------------

Deno.test("differs: any difference (incl. rollback) is an update", () => {
	assert(differs("1.0.0", "2.0.0"));
	assert(differs("2.0.0", "1.0.0")); // direction-agnostic
	assert(!differs("1.0.0", "1.0.0"));
});

Deno.test("semverNewer: only strictly-newer, prerelease-aware, lenient fallback", () => {
	assert(semverNewer("1.0.0", "2.0.0"));
	assert(semverNewer("1.0.0", "1.0.1"));
	assert(semverNewer("1.0.0-rc.1", "1.0.0")); // prerelease < release
	assert(!semverNewer("2.0.0", "1.0.0")); // older
	assert(!semverNewer("1.0.0", "1.0.0")); // equal
	assert(!semverNewer("1.0.0", "1.0.0-rc.1"));
	// unparseable input → falls back to `differs`
	assert(semverNewer("abc", "def"));
	assert(!semverNewer("abc", "abc"));
});

// --- extractors ------------------------------------------------------------

Deno.test("fromJson reads + coerces the version key", async () => {
	assertEquals(await fromJson()(new Response(`{"version":"1.2.3"}`)), "1.2.3");
	assertEquals(await fromJson()(new Response(`{"other":"x"}`)), null);
	assertEquals(await fromJson("build")(new Response(`{"build":42}`)), "42");
});

Deno.test("fromHeader reads the named header", async () => {
	const r = new Response("", { headers: { "x-version": "9.9.9" } });
	assertEquals(await fromHeader("x-version")(r), "9.9.9");
	assertEquals(await fromHeader("missing")(r), null);
});

Deno.test("fromText trims; empty body is a soft miss", async () => {
	assertEquals(await fromText()(new Response("  1.2.3\n")), "1.2.3");
	assertEquals(await fromText()(new Response("   ")), null);
});

// --- monitor: worker + state transitions -----------------------------------

Deno.test("no current: populates latest, no update; setCurrent re-evaluates", async () => {
	const vm = createVersionMonitor({ fetcher: () => resp("2.0.0") });
	await vm.check();
	assertEquals(vm.get().current, null);
	assertEquals(vm.get().latest, "2.0.0");
	assertEquals(vm.get().updateAvailable, false);

	vm.setCurrent("1.0.0");
	assertEquals(vm.get().updateAvailable, true); // re-eval against known latest
});

Deno.test("match: no update flagged", async () => {
	const vm = createVersionMonitor({ current: "1.0.0", fetcher: () => resp("1.0.0") });
	await vm.check();
	assertEquals(vm.get().latest, "1.0.0");
	assertEquals(vm.get().updateAvailable, false);
	assertEquals(vm.get().errorCount, 0);
});

Deno.test("mismatch: latches updateAvailable and fires callback once", async () => {
	let fired = 0;
	const vm = createVersionMonitor({
		current: "1.0.0",
		fetcher: () => resp("2.0.0"),
		onUpdateAvailable: () => void fired++,
	});
	await vm.check();
	assertEquals(vm.get().updateAvailable, true);
	assertEquals(fired, 1);

	await vm.check(); // still 2.0.0
	assertEquals(fired, 1); // latched — not fired again
});

Deno.test("errors increment errorCount and reset on success", async () => {
	let mode: "fail" | "ok" = "fail";
	const vm = createVersionMonitor({
		current: "1.0.0",
		fetcher: () => mode === "fail" ? Promise.reject(new Error("net")) : resp("1.0.0"),
	});
	await vm.check();
	assertEquals(vm.get().errorCount, 1);
	assertEquals(vm.get().latest, null);
	assert(vm.get().lastError instanceof Error);

	await vm.check();
	assertEquals(vm.get().errorCount, 2);

	mode = "ok";
	await vm.check();
	assertEquals(vm.get().errorCount, 0);
	assertEquals(vm.get().lastError, null);
	assertEquals(vm.get().latest, "1.0.0");
});

Deno.test("comparator that throws is treated as no-update, not a failed check", async () => {
	const vm = createVersionMonitor({
		current: "1.0.0",
		fetcher: () => resp("2.0.0"),
		compare: () => {
			throw new Error("boom");
		},
	});
	await vm.check();
	const s = vm.get();
	assertEquals(s.updateAvailable, false);
	assertEquals(s.errorCount, 0); // NOT counted as an error
	assertEquals(s.lastError, null);
	assertEquals(s.latest, "2.0.0");
});

Deno.test("check() shares a single in-flight request", async () => {
	let calls = 0;
	const vm = createVersionMonitor({
		current: "1.0.0",
		fetcher: () => {
			calls++;
			return resp("1.0.0");
		},
	});
	const [a, b] = await Promise.all([vm.check(), vm.check()]);
	assertEquals(calls, 1);
	assertEquals(a.latest, "1.0.0");
	assertEquals(b.latest, "1.0.0");
});

Deno.test("custom extract + headers getter are honored", async () => {
	let seenHeader: string | null = null;
	const vm = createVersionMonitor({
		current: "1.0.0",
		extract: fromHeader("x-version"),
		headers: () => ({ authorization: "Bearer t" }),
		fetcher: (_input, init) => {
			seenHeader = new Headers(init.headers).get("authorization");
			return Promise.resolve(
				new Response("", { headers: { "x-version": "2.0.0" } }),
			);
		},
	});
	await vm.check();
	assertEquals(seenHeader, "Bearer t");
	assertEquals(vm.get().latest, "2.0.0");
	assertEquals(vm.get().updateAvailable, true);
});

// --- monitor: external feed (setLatest) ------------------------------------

Deno.test("setLatest drives the compare path without polling; latches once", () => {
	let fired = 0;
	let calls = 0;
	const vm = createVersionMonitor({
		current: "1.0.0",
		fetcher: () => {
			calls++;
			return resp("ignored");
		},
		onUpdateAvailable: () => void fired++,
	});
	// no start() — purely externally fed
	vm.setLatest("1.0.0");
	assertEquals(vm.get().latest, "1.0.0");
	assertEquals(vm.get().updateAvailable, false);

	vm.setLatest("2.0.0");
	assertEquals(vm.get().updateAvailable, true);
	assertEquals(fired, 1);

	vm.setLatest("2.0.0"); // repeated signal (e.g. every connection probe)
	vm.setLatest("3.0.0");
	assertEquals(fired, 1); // latched — notified once
	assertEquals(calls, 0); // never polled
	assert(vm.get().lastCheckedAt !== null);
});

Deno.test("setLatest before current: no update until setCurrent", () => {
	const vm = createVersionMonitor({ fetcher: () => resp("x") });
	vm.setLatest("2.0.0");
	assertEquals(vm.get().updateAvailable, false);
	assertEquals(vm.get().current, null);
	vm.setCurrent("1.0.0");
	assertEquals(vm.get().updateAvailable, true);
});

Deno.test("setLatest honors a custom comparator (semverNewer)", () => {
	let fired = 0;
	const vm = createVersionMonitor({
		current: "2.0.0",
		compare: semverNewer,
		onUpdateAvailable: () => void fired++,
	});
	vm.setLatest("1.0.0"); // older → not an update under semverNewer
	assertEquals(vm.get().updateAvailable, false);
	assertEquals(fired, 0);
	vm.setLatest("2.1.0"); // strictly newer
	assertEquals(vm.get().updateAvailable, true);
	assertEquals(fired, 1);
});

// --- monitor: lifecycle (works off-browser with an injected fetcher) --------

Deno.test("stopOnUpdate stops the loop when an update is found", async () => {
	const vm = createVersionMonitor({ current: "1.0.0", fetcher: () => resp("2.0.0") });
	vm.start();
	await vm.check(); // shares the immediate check fired by start()
	assertEquals(vm.get().updateAvailable, true);
	assertEquals(vm.isRunning(), false); // stopped on update
	vm.destroy();
});

Deno.test("stop() during a pending extract does not latch/fire a post-stop update", async () => {
	let releaseExtract!: (v: string) => void;
	const gate = new Promise<string>((r) => {
		releaseExtract = r;
	});
	let fired = 0;
	const vm = createVersionMonitor({
		current: "1.0.0",
		fetcher: () => Promise.resolve(new Response("ignored")),
		extract: () => gate, // resolves only when we release it
		onUpdateAvailable: () => void fired++,
	});
	vm.start(); // immediate check: fetch resolves, then awaits the gated extract
	const p = vm.check(); // shares the in-flight promise
	await new Promise((r) => setTimeout(r, 0)); // advance to the extract await
	vm.stop(); // aborts the in-flight check (ABORT_BY_STOP)
	releaseExtract("2.0.0"); // extract resolves AFTER stop
	await p;
	assertEquals(fired, 0); // no post-stop notification
	assertEquals(vm.get().updateAvailable, false); // not latched
	assertEquals(vm.isRunning(), false);
});

Deno.test("loop runs off-browser; stop() ends it cleanly", async () => {
	const vm = createVersionMonitor({ current: "1.0.0", fetcher: () => resp("1.0.0") });
	vm.start();
	await vm.check();
	assertEquals(vm.get().latest, "1.0.0");
	assertEquals(vm.isRunning(), true); // no update → still running
	vm.stop();
	assertEquals(vm.isRunning(), false);
});

// --- chunk guard -----------------------------------------------------------

Deno.test("isChunkLoadError matches the browser messages + Vite preload + shapes", () => {
	const positives: unknown[] = [
		"Failed to fetch dynamically imported module: https://x/a.js",
		"error loading dynamically imported module",
		"Importing a module script failed.",
		// Vite __vitePreload failures (CSS link or module dep) — dispatched as
		// vite:preloadError but also surfaced as plain Errors in some flows.
		"Unable to preload CSS for https://x/assets/Foo-abcd1234.css",
		new Error("Unable to preload module for /assets/Bar-9f8e7d6c.js"),
		new Error("Failed to fetch dynamically imported module"),
		{ reason: new Error("error loading dynamically imported module") }, // rejection event
		{ message: "Importing a module script failed" }, // error event
		// ErrorEvent with empty message but a populated .error
		{ message: "", error: new Error("Failed to fetch dynamically imported module") },
	];
	for (const p of positives) assert(isChunkLoadError(p), `expected match: ${p}`);

	const negatives: unknown[] = [
		"TypeError: x is not a function",
		new Error("network down"),
		null,
		undefined,
		{},
		42,
	];
	for (const n of negatives) {
		assertEquals(isChunkLoadError(n), false, `expected no match: ${n}`);
	}
});

Deno.test("guardChunkErrors is a no-op off-browser", () => {
	const teardown = guardChunkErrors();
	assertEquals(typeof teardown, "function");
	teardown(); // does not throw
});

Deno.test("lazyImport retries a transient chunk error, then succeeds", async () => {
	let attempts = 0;
	const factory = (): Promise<{ ok: boolean }> => {
		attempts++;
		return attempts === 1
			? Promise.reject(new Error("error loading dynamically imported module"))
			: Promise.resolve({ ok: true });
	};
	const mod = await lazyImport(factory, { retries: 1, retryDelayMs: 1 });
	assertEquals(attempts, 2);
	assertEquals(mod.ok, true);
});

Deno.test("lazyImport rethrows non-chunk errors without retrying", async () => {
	let attempts = 0;
	const factory = (): Promise<never> => {
		attempts++;
		return Promise.reject(new Error("boom"));
	};
	await assertRejects(
		() => lazyImport(factory, { retries: 3, retryDelayMs: 1 }),
		Error,
		"boom",
	);
	assertEquals(attempts, 1);
});

Deno.test("lazyImport reacts once after exhausting retries (loop-guarded)", async () => {
	await withFakeBrowser(async () => {
		let reloads = 0;
		const onStale = (): void => void reloads++;
		const stale = (): Promise<never> =>
			Promise.reject(new Error("Failed to fetch dynamically imported module"));

		await assertRejects(() =>
			lazyImport(stale, { retries: 1, retryDelayMs: 1, onStale })
		);
		assertEquals(reloads, 1); // reacted once after 2 failed attempts

		await assertRejects(() => lazyImport(stale, { retries: 0, onStale }));
		assertEquals(reloads, 1); // within grace window → suppressed
	});
});

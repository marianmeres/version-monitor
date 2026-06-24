import { npmBuild, versionizeDeps } from "@marianmeres/npmbuild";

const denoJson = JSON.parse(Deno.readTextFileSync("deno.json"));

await npmBuild({
	name: denoJson.name,
	version: denoJson.version,
	repository: denoJson.name.replace(/^@/, ""),
	dependencies: versionizeDeps(
		[
			"@marianmeres/ticker",
			"@marianmeres/store",
			"@marianmeres/semver",
			"@marianmeres/clog",
		],
		denoJson,
	),
});

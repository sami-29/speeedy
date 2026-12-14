#!/usr/bin/env node
// Runs between `vite build` and the upload: reads every built page, hashes its inline scripts,
// and writes the Content-Security-Policy into the build's own `_headers`, so the file Cloudflare
// Pages serves already carries the hashes for the scripts that build produced.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	contentSecurityPolicies,
	inlineScriptHashes,
	withPolicies,
} from "./csp.ts";

// `fileURLToPath`, not `.pathname`: on Windows the latter keeps `%20` and repeats the drive.
const build = fileURLToPath(new URL("../build/", import.meta.url));
const pages = readdirSync(build, { recursive: true })
	.map(String)
	.filter((name) => name.endsWith(".html"));

const hashes = new Set<string>();
for (const page of pages) {
	for (const hash of inlineScriptHashes(
		readFileSync(join(build, page), "utf8"),
	))
		hashes.add(hash);
}
if (hashes.size === 0)
	throw new Error(
		`csp: no inline script in ${pages.length} built page(s); the policy would cover nothing`,
	);

const file = join(build, "_headers");
const patched = withPolicies(
	readFileSync(file, "utf8"),
	contentSecurityPolicies([...hashes]),
);
const policies = patched
	.split("\n")
	.filter((line) => /^\s*Content-Security-Policy:/i.test(line));
if (policies.length !== 2)
	throw new Error(`csp: ${policies.length} policies in _headers, expected two`);

writeFileSync(file, patched);
console.log(
	`csp: ${hashes.size} inline script hash(es) written into build/_headers`,
);

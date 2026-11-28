// Writes a release's NOTICE.md: the credits for the plugin's data, and the notices that the
// licences of the third-party code it ships require. Part of assembling a release
// (release-plugin.mjs), so `just package` and the Release workflow always generate it from the
// dependencies they are packaging. It is never committed.
//
// What goes in:
// - plugins/<id>/data-notice.md, written by hand: the data sources and what their terms require.
// - Rust libraries compiled into the sidecar, from its Cargo.lock for every release platform.
// - npm packages bundled into index.js or procedure.js (found in the built files).
// - For a sidecar, the Rust standard library and, for the Windows binary, the MinGW-w64 runtime
//   (the Release workflow builds Windows sidecars with MinGW; see .github/workflows/release.yml).
// A plugin with none of these gets no NOTICE.md.
//
// Only what some licence asks for is listed. Left out: build-time code (procedural macros and what
// only they use) and libraries also offered under Zlib, 0BSD or the Unlicense, which ask for no
// notice with a compiled program. The standard MIT text is printed once, under every copyright line.
//
// Needs Node, npm packages installed and, for sidecars, Cargo. It reads nothing from the
// machine's compilers. It stops, and so does packaging, rather than leave a text out.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PLATFORMS } from "./platforms.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const text = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/^﻿/, "").trim();
const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense)/i;

/**
 * Libraries that carry other people's code, with its licence file in a subfolder. `ship` lists the
 * files whose notices the compiled program needs, `skip` alternatives and duplicates. A subfolder
 * licence in neither stops the run: read it, then add it here.
 */
const BUNDLED = {
	ring: {
		ship: ["third_party/fiat/LICENSE", "src/polyfill/once_cell/LICENSE-MIT"],
		skip: ["src/polyfill/once_cell/LICENSE-APACHE"], // the same code under the other choice
	},
	ureq: { ship: ["src/chunked/LICENSE-MIT"], skip: ["src/chunked/LICENSE-APACHE"] },
	// The zstd C library; its COPYING is the GPL alternative to this BSD licence.
	"zstd-sys": { ship: ["zstd/LICENSE"], skip: ["zstd/COPYING"] },
};

// --- The MIT licence, whose wording is the same from library to library -------------------------

const MIT_BODY = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/** Layout, quote marks, list dashes and capitals differ between copies; the words do not. */
const words = (s) => s.toLowerCase().replace(/[“”"'`*_-]/g, "").replace(/\s+/g, " ").trim();
const COPYRIGHT = /^(Copyright\b(?! (notice|holder))|COPYRIGHT\b(?! (NOTICE|HOLDER))|©|\(c\) )/;

/** The copyright lines of a file that is the plain MIT licence and nothing else, else null. */
function plainMit(body) {
	const owners = [];
	const rest = [];
	for (const line of body.split("\n")) {
		const trimmed = line.trim();
		if (COPYRIGHT.test(trimmed)) owners.push(trimmed);
		else if (!/^#*\s*(the )?mit licen[cs]e( \(mit\))?:?$/i.test(trimmed) && !/^all rights reserved\.?$/i.test(trimmed)) {
			rest.push(line);
		}
	}
	return words(rest.join("\n")) === words(MIT_BODY) ? owners : null;
}

/** The licence files that must go out with a package; none if a free choice asks for none. */
function required(licence, files) {
	const choice = String(licence ?? "").replace(/\//g, " OR ");
	if (!choice.includes(" AND ")) {
		if (/\b(Zlib|0BSD|Unlicense)\b/.test(choice)) return [];
		const mit = files.filter((f) => /^licen[cs]e-mit/i.test(f));
		if (/\bMIT\b/.test(choice) && mit.length) return mit;
	}
	return files;
}

/** Licence files below the top folder of a package, as forward-slash paths. */
function nestedLicences(dir, at = dir, depth = 0) {
	return readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
		const path = join(at, entry.name);
		if (entry.isDirectory()) {
			const skipped = ["target", ".git", "tests", "benches", "examples", "node_modules"];
			return depth < 4 && !skipped.includes(entry.name) ? nestedLicences(dir, path, depth + 1) : [];
		}
		return depth > 0 && LICENCE_FILE.test(entry.name) && !/\.(rs|c|h|js|ts)$/.test(entry.name)
			? [relative(dir, path).split(sep).join("/")]
			: [];
	});
}

/** The notices collected for one plugin. */
function collector() {
	const mit = new Map();
	const others = new Map();
	return {
		mit,
		others,
		add(name, file, body) {
			const owners = plainMit(body);
			if (owners) {
				mit.set(name, [...new Set([...(mit.get(name) ?? []), ...owners])]);
				return;
			}
			// Identical files are printed once, under every library that ships them.
			const same = body.replace(/\s+/g, " ");
			const entry = others.get(same) ?? { body, of: [] };
			entry.of.push(`${name} (${file})`);
			others.set(same, entry);
		},
		/** One package: its own licence files and, for those listed, bundled code's. */
		addPackage(label, name, licence, dir) {
			const files = readdirSync(dir).filter((f) => LICENCE_FILE.test(f));
			if (!files.length) throw new Error(`${label} (${licence}) ships no licence file; add its notice by hand`);
			for (const file of required(licence, files)) this.add(label, file, text(join(dir, file)));
		},
	};
}

function rustNotices(sidecar, into) {
	const cargo = (...args) => execFileSync("cargo", args, { cwd: sidecar, encoding: "utf8", maxBuffer: 1 << 28 });
	const own = /^name\s*=\s*"([^"]+)"/m.exec(text(join(sidecar, "Cargo.toml")))[1];
	const used = new Set();
	for (const { triples } of Object.values(PLATFORMS)) {
		const tree = cargo("tree", "-e", "normal,no-proc-macro", "--target", triples[0], "--prefix", "none", "--format", "{p}");
		for (const line of tree.split("\n")) {
			const [name, version] = line.trim().split(" ");
			if (name && name !== own) used.add(`${name} ${version.replace(/^v/, "")}`);
		}
	}
	const packages = JSON.parse(cargo("metadata", "--format-version", "1")).packages;
	for (const key of [...used].sort()) {
		const [name, version] = key.split(" ");
		const pack = packages.find((p) => p.name === name && p.version === version);
		if (!pack) throw new Error(`no metadata for ${key}`);
		const dir = dirname(pack.manifest_path);
		into.addPackage(key, name, pack.license, dir);
		const known = BUNDLED[name] ?? { ship: [], skip: [] };
		for (const file of nestedLicences(dir)) {
			if (known.ship.includes(file)) into.add(key, file, text(join(dir, file)));
			else if (!known.skip.includes(file)) throw new Error(`${key} has an unreviewed licence file: ${file} (see BUNDLED)`);
		}
	}
}

/** The npm packages esbuild put into the built files, found by the path comments it leaves. */
function npmNotices(pluginDir, releaseDir, into) {
	const found = new Set();
	for (const file of ["index.js", "procedure.js"]) {
		const built = join(releaseDir, file);
		if (!existsSync(built)) continue;
		for (const [, path] of text(built).matchAll(/^\s*\/\/ (\S*node_modules\/(?:@[^/\s]+\/)?[^/\s]+)\//gm)) found.add(path);
	}
	for (const path of [...found].sort()) {
		// esbuild writes these relative to the plugins folder.
		const at = join(dirname(pluginDir), path);
		const info = JSON.parse(text(join(at, "package.json")));
		into.addPackage(`${info.name} ${info.version}`, info.name, info.license, at);
	}
}

/** A fence longer than any run of backticks inside. */
const block = (body) => {
	const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	return `${fence}text\n${body}\n${fence}`;
};

/**
 * Writes `releaseDir`/NOTICE.md for the plugin in `pluginDir`, reading the built files already in
 * `releaseDir`. Writes nothing when there is nothing to give notice of.
 */
export function writeNotice(pluginDir, releaseDir) {
	const name = JSON.parse(text(join(pluginDir, "manifest.json"))).name;
	const into = collector();
	const dataFile = join(pluginDir, "data-notice.md");
	const data = existsSync(dataFile) ? text(dataFile) : "";
	const sidecar = join(pluginDir, "sidecar");
	const hasSidecar = existsSync(join(sidecar, "Cargo.toml"));
	if (hasSidecar) {
		into.mit.set("The Rust standard library", ["Copyright (c) The Rust Project contributors"]);
		rustNotices(sidecar, into);
	}
	npmNotices(pluginDir, releaseDir, into);
	if (!data && !into.mit.size && !into.others.size) return;
	const lines = [
		"# Third-party notices",
		"",
		`These cover material by others that ${name} includes or uses, where its terms ask for a notice,`,
		"and the sources of its data. They do not set the licence of the plugin's own code.",
	];
	if (data) lines.push("", data);
	if (into.mit.size) {
		lines.push(
			"",
			"## Code under the MIT licence",
			"",
			"Part of the plugin, under the MIT licence (chosen where there is a choice):",
			"",
			...[...into.mit].map(([lib, owners]) => `- ${lib}${owners.length ? `: ${owners.join("; ").replace(/[<>]/g, (c) => `\\${c}`)}` : ""}`),
			"",
			block(MIT_BODY),
		);
	}
	if (into.others.size) {
		lines.push("", "## Code under other terms");
		for (const t of into.others.values()) lines.push("", `### ${t.of.join(", ")}`, "", block(t.body));
	}
	if (hasSidecar) {
		lines.push("", "## MinGW-w64 runtime (Windows version only)", "", block(text(join(here, "notices", "mingw-w64-runtime.txt"))));
	}
	writeFileSync(join(releaseDir, "NOTICE.md"), lines.join("\n") + "\n");
}

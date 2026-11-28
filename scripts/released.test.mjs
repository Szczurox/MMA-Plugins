// node --test scripts/released.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isReleased } from "./released.mjs";

function plugin(packageJson) {
	const dir = mkdtempSync(join(tmpdir(), "released-"));
	if (packageJson !== undefined) writeFileSync(join(dir, "package.json"), packageJson);
	return dir;
}

test("a plugin is released unless its package.json opts out with mma.release false", () => {
	const dirs = [];
	const check = (json, expected) => {
		const dir = plugin(json);
		dirs.push(dir);
		assert.equal(isReleased(dir), expected, String(json));
	};
	check(undefined, true); // no package.json
	check("{}", true);
	check('{"mma":{}}', true);
	check('{"mma":{"release":true}}', true);
	check('{"mma":{"release":false}}', false);
	check('{"name":"x","mma":{"release":false},"scripts":{}}', false);
	// Only the boolean false opts out; other values and a broken file do not.
	check('{"mma":{"release":"false"}}', true);
	check('{"mma":{"release":0}}', true);
	check("{ not json", true);
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

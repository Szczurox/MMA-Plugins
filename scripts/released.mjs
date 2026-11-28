// Whether a plugin takes part in releases.
//
// A plugin opts out with `"mma": { "release": false }` in its package.json (not in manifest.json,
// which MMA itself reads). It is then left out of the release plan, the per-plugin releases and
// the bundle, and `just package` and the Release workflow skip it. Naming it explicitly still
// works (`just package <id>`), and sync, test and dev are not affected. Anything else, including no
// `mma` key at all, means the plugin is released.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** True unless the plugin folder's package.json says `mma.release` is `false`. */
export function isReleased(pluginDir) {
	const file = join(pluginDir, "package.json");
	if (!existsSync(file)) return true;
	try {
		return JSON.parse(readFileSync(file, "utf8")).mma?.release !== false;
	} catch {
		return true;
	}
}

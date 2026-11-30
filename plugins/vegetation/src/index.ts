// Vegetation: how much tree cover there is beside the road at each location, how high it is, and
// the type of vegetation there. Targets MMA 0.13.x.
//
// Data enrichment only: no sidebar. The work happens in procedure.ts.

import { DEFAULTS, type Rules, checkRules } from "./rules";
import { TYPES } from "./types";

const { registerPlugin, registerProvider } = MMA;

/** The installed settings.json, read the way MMA reads the plugin's own script. */
async function readSettings(): Promise<{ rules: Rules; problems: string[] }> {
	try {
		const { path } = await MMA.cmd.getDataLocation();
		const reply = await fetch(MMA.mmaBufUrl(`${path}/plugins/vegetation/settings.json`));
		if (!reply.ok) throw new Error(await reply.text());
		return checkRules(JSON.parse(await reply.text()));
	} catch (e) {
		return { rules: DEFAULTS, problems: [String(e)] };
	}
}

// Awaited here, while MMA is still loading the script, so that `activate` can register at once:
// MMA only takes a provider back on deactivation if it was registered without waiting.
const { rules, problems } = await readSettings();

registerPlugin({
	activate() {
		if (problems.length > 0) {
			const message = `Vegetation settings.json: ${problems.join("; ")}. Built-in values are used there.`;
			console.warn(message);
			MMA.toast(message, 15000);
		}
		registerProvider({
			id: "vegetation",
			label: "Vegetation",
			fieldDefs: {
				vegetationType: {
					type: "enum",
					label: "Vegetation type",
					values: TYPES.map((t) => ({ value: t.key, label: t.label })),
					comparison: null,
				},
				treeCover: { type: "number", label: `Tree cover within ${rules.radiusMetres} m (%)`, values: null, comparison: null },
				canopyHeight: { type: "number", label: "Average canopy height (m)", values: null, comparison: null },
			},
			// A moved location loses these values, which belonged to where it was.
			requires: ["lat", "lng"],
			procedure: {
				entry: "procedure.js",
				// Reaches every batch as `cfg.config`.
				config: rules,
				// Small batches, so that even a small map is worked by many copies at once: MMA
				// runs up to one per logical processor (no `instances` here), and unpacking
				// blocks is slow in each. Locations of one batch share downloads.
				batch: { mode: "chunk", size: 24 },
				retry: { attempts: 4, on: [429, 500, 502, 503, 504] },
			},
		});
	},
});

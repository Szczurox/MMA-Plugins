// Weather+: historical cloud cover at the exact capture time, from satellite data with ERA5 as the
// backup. Targets MMA 0.13.x.
//
// Data enrichment only: no sidebar. The work happens in procedure.ts, which hands rows to the
// bundled sidecar. The cloudCover key matches the upstream Weather plugin, so Moon's cloud-aware
// verdict reads either; disable the upstream Weather plugin while this one is on, since two
// providers cannot own the same field. cloudSource says where each value came from.

import { SOURCES } from "./sources";

const { registerPlugin, registerProvider } = MMA;

registerPlugin({
	activate() {
		registerProvider({
			id: "weatherPlus",
			label: "Weather+",
			// Opt-in: a run only fetches cloud cover when the user ticks it.
			defaultOff: true,
			fieldDefs: {
				cloudCover: { type: "number", label: "Cloud cover (%)", values: null, comparison: null },
				cloudSource: { type: "enum", label: "Cloud data source", values: SOURCES, comparison: null },
			},
			requires: ["datetime"],
			procedure: {
				entry: "procedure.js",
				// One helper run per chunk: rows in it share what is downloaded, so big chunks
				// help, while a chunk stays short enough to cancel promptly.
				batch: { mode: "chunk", size: 5000 },
				instances: 1,
			},
		});
	},
});

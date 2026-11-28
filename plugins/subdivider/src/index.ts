// Subdivider: county, locality and road name for each pano. Targets MMA 0.13.x.
//
// Data enrichment only: no sidebar. The work happens in procedure.ts. Locality and road come
// from Street View's own metadata for the pano, as the Map-Making Helper userscript does; the
// county (second-level subdivision) comes from the bundled sidecar, which looks the point up in
// the country's ADM2 boundaries. Country and primary subdivision are left to MMA's own enrichment.
// Two providers, so each source has its own requirements and request policy.

const { registerPlugin, registerProvider } = MMA;

const text = (label: string) => ({ type: "string" as const, label, values: null, comparison: null });

registerPlugin({
	activate() {
		registerProvider({
			id: "subdivider",
			label: "Subdivider: locality and road",
			fieldDefs: {
				locality: text("Locality"),
				road: text("Road"),
			},
			// Both are read from the pano's metadata, so the pano id must be resolved first.
			requires: ["panoId"],
			procedure: {
				entry: "procedure.js",
				config: JSON.stringify({ kind: "street" }),
				// Pano ids go 50 to a request, so a chunk of 5000 is about 100 requests.
				batch: { mode: "chunk", size: 5000 },
				inflight: 4,
				retry: { attempts: 4, on: [429, 500, 502, 503, 504] },
			},
		});
		registerProvider({
			id: "subdividerCounty",
			label: "Subdivider: county",
			fieldDefs: {
				secondarySubdivision: text("Secondary subdivision"),
			},
			// The sidecar picks the country's boundary file from the country code.
			requires: ["countryCode"],
			procedure: {
				entry: "procedure.js",
				config: JSON.stringify({ kind: "county" }),
				// One helper run per chunk: it reads each country's boundaries once, so big chunks
				// amortise that, while a chunk stays short enough to cancel promptly.
				batch: { mode: "chunk", size: 20000 },
				instances: 1,
			},
		});
	},
});

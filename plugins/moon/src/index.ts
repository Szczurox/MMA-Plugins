import type { FieldDef } from "mma-plugin-types";

const { registerPlugin, registerProvider } = MMA;

const enumField = (label: string, pairs: [string, string][]): FieldDef => ({
	type: "enum",
	label,
	values: pairs.map(([value, label]) => ({ value, label })),
	comparison: null,
});

const numberField = (label: string, comparison: FieldDef["comparison"] = null): FieldDef => ({
	type: "number",
	label,
	values: null,
	comparison,
});

const FIELDS = {
	moonVisibility: enumField("Moon visibility", [
		["yes", "Visible"],
		["low", "Marginal"],
		["no", "Not visible"],
	]),
	moonPhase: enumField("Moon phase", [
		["new", "New moon"],
		["waxingCrescent", "Waxing crescent"],
		["firstQuarter", "First quarter"],
		["waxingGibbous", "Waxing gibbous"],
		["full", "Full moon"],
		["waningGibbous", "Waning gibbous"],
		["lastQuarter", "Last quarter"],
		["waningCrescent", "Waning crescent"],
	]),
	moonIllumination: numberField("Moon illumination (%)"),
	moonDirection: enumField(
		"Moon direction",
		["N", "NE", "E", "SE", "S", "SW", "W", "NW"].map(
			(d) => [d, d] as [string, string],
		),
	),
	moonAzimuth: numberField("Moon azimuth", { type: "circular", period: 360 }),
	moonAltitude: numberField("Moon altitude"),
};

const pick = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, FIELDS[k as keyof typeof FIELDS]]));

// Two providers over one procedure, so a field can depend on weather without the rest doing so.
// `requires` is per provider in MMA, hence the split.
const PROVIDERS = [
	{
		id: "moon",
		label: "Moon position",
		group: "position",
		keys: ["moonPhase", "moonIllumination", "moonDirection", "moonAzimuth", "moonAltitude"],
		requires: ["datetime"],
	},
	{
		id: "moonVisibility",
		label: "Moon visibility",
		group: "visibility",
		keys: ["moonVisibility"],
		// Visibility accounts for cloud cover, so it waits for Weather and skips locations without it.
		requires: ["datetime", "cloudCover"],
	},
];

registerPlugin({
	activate() {
		for (const p of PROVIDERS) {
			registerProvider({
				id: p.id,
				label: p.label,
				fieldDefs: pick(p.keys),
				requires: p.requires,
				procedure: {
					entry: "procedure.js",
					config: JSON.stringify({ group: p.group }),
					batch: { mode: "chunk", size: 10000 },
				},
			});
		}
	},
});

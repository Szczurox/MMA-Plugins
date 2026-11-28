// __TITLE__. Targets MMA 0.13.x.

const { registerPlugin, registerProvider } = MMA;

const FIELD = { key: "example", label: "Example" };

registerPlugin({
	activate() {
		registerProvider({
			id: "__ID__",
			label: "__TITLE__",
			fieldDefs: {
				[FIELD.key]: { type: "number", label: FIELD.label, values: null, comparison: null },
			},
			procedure: { entry: "procedure.js", batch: { mode: "chunk", size: 1000 } },
		});
	},
});

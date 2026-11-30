// Loads the built UI module into a stand-in for the app, to check how it is wired up.
import { test } from "node:test";
import assert from "node:assert/strict";

const ULURU = {
	h: 324,
	i: "t1_qgmpvdn8",
	o: ["v|mN}b~nAbAhAbBEnBeCw@cAe@iGs@sAwBtBeAdD@dC"],
};

const locations = new Map([
	[1, { lat: -25.34, lng: 131.04, terrainBlobs: [ULURU] }],
	[2, { lat: -25.2, lng: 131.0 }],
]);
const events = {};
const writes = [];
const layers = [];
let finalized = 0;
const host = {
	createDeckOverlay: () => ({
		setProps: (props) => layers.push(props.layers[0].props),
		finalize: () => finalized++,
	}),
};
const bindings = new Set();
/** MMA replaces the map when the user switches between the vector map and the others. */
const replaceMap = () => {
	for (const binding of bindings) {
		binding.detach();
		binding.detach = binding.attach(host);
	}
};
let plugin;
let fieldDefs;

const setting = (fallback) => {
	let value = fallback;
	return { get: () => value, set: (v) => (value = v), use: () => [value, () => {}], on: () => () => {} };
};

// The build adds the stylesheet to the page when the module loads.
const styles = [];
globalThis.document = {
	head: { querySelectorAll: () => [], appendChild: (element) => styles.push(element) },
	createElement: () => ({ dataset: {} }),
};

globalThis.__mma_require = (name) => {
	if (name === "@deck.gl/layers") {
		return {
			PolygonLayer: class {
				constructor(props) {
					this.props = props;
				}
			},
		};
	}
	const hook = () => null;
	return {
		jsx: hook,
		jsxs: hook,
		Fragment: null,
		useEffect: hook,
		useMemo: hook,
		useState: hook,
		useSyncExternalStore: hook,
	};
};
globalThis.MMA = {
	registerPlugin: (p) => (plugin = p),
	registerPluginFieldDefs: (d) => (fieldDefs = d),
	waitForMapHost: async () => host,
	// As in the app: attaches to the current map and to every map that replaces it.
	MapHost: {
		each: (attach) => {
			const binding = { attach, detach: attach(host) };
			bindings.add(binding);
			return () => {
				bindings.delete(binding);
				binding.detach();
			};
		},
	},
	on: (event, listener) => {
		events[event] = listener;
		return () => delete events[event];
	},
	has: (field) => ({ type: "Has", field }),
	pluginSetting: (_id, _key, fallback) => setting(fallback),
	Store: { get: () => ({ mapId: "map-1" }) },
	selectorForPick: (choice) => ({ type: choice.pick === "all" ? "Everything" : "Selected" }),
	useSelectorPick: () => null,
	// A column query answers with one array per requested field, a count with a number.
	Query: {
		read: async (selector, ask) => {
			const rows = [...locations].filter(([, l]) => selector.type === "Everything" || l[selector.field]);
			if (ask.kind === "count") return rows.length;
			return ask.fields.map((field) => rows.map(([id, l]) => (field === "id" ? id : l[field])));
		},
	},
	Edit: {
		locations: async (target, rows) => {
			writes.push({ target, rows });
			for (const { put } of rows) Object.assign(locations.get(put.id), put.extra);
		},
	},
	sidecar: {},
	ui: {},
};

await import(new URL("../build/index.js", import.meta.url).href);
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test("opening a map draws the stored blobs, deleting the carrier rehomes them, closing cleans up", async () => {
	assert.ok(plugin.sidebar, "the plugin has a menu entry with a sidebar");
	// Without this the sidebar's sections are squeezed and cut off.
	assert.match(styles[0].textContent, /\.terrain-sidebar \.plugin-sidebar__body > \*[^}]*flex-shrink: 0/);
	const close = plugin.activate();
	await settle();
	assert.equal(fieldDefs.terrainBlobs.type, "array");
	assert.equal(fieldDefs.terrain.type, "number");
	const drawn = layers.at(-1);
	assert.equal(drawn.data.length, 1);
	assert.equal(drawn.getPolygon(drawn.data[0]), drawn.data[0].polygon);
	assert.equal(drawn.getFillColor(drawn.data[0]).length, 4);
	assert.equal(writes.length, 0, "opening a map edits nothing");

	locations.delete(1);
	events["store:change"]({ added: [], updated: [], removed: [1] });
	await settle(900); // past the debounce
	assert.deepEqual(writes, [
		{ target: { kind: "map", id: "map-1" }, rows: [{ put: { id: 2, extra: { terrainBlobs: [ULURU] } } }] },
	]);
	assert.equal(layers.at(-1).data.length, 1);

	const draws = layers.length;
	replaceMap();
	assert.equal(finalized, 1, "the old map's surface goes");
	assert.equal(layers.length, draws + 1, "the new map is drawn on");
	assert.equal(layers.at(-1).data.length, 1);

	close();
	assert.equal(finalized, 2);
	assert.equal(bindings.size, 0);
	assert.deepEqual(Object.keys(events), []);
});

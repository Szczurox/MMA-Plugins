// Terrain: draws the things that stick out of the landscape around the map's locations.
// Targets MMA 0.13.x. The sidecar finds them from elevation data; they are stored on the
// locations (blobs.ts), so they travel with the map, and heal when a carrier is deleted
// (session.ts).

import { PolygonLayer } from "@deck.gl/layers";
import type { MapHost } from "mma-plugin-types";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createMapOverlay } from "../../../scaffold/ui/map-overlay";
import { CHECKED, FIELD, landmarks, parseBlobs, seamGroups, shapes } from "./blobs";
import type { Holdings, Landmark, Shape } from "./blobs";
import { createSession } from "./session";
import type { Host, Line, Session, State } from "./session";
import { NO_SIGHTINGS, parseLinks, parseRays, SEES, viewersOf } from "./sight";
import type { Cover, Sightings } from "./sight";
import "./terrain.css";

const {
	registerPlugin,
	registerPluginFieldDefs,
	waitForMapHost,
	on,
	has,
	pluginSetting,
	selection,
	selectorForPick,
	useSelectorPick,
	Query,
	Edit,
	sidecar,
	ui: { Sidebar, Section, SwitchRow, Field, Slider, Button, SelectorPicker },
} = MMA;

const PLUGIN_ID = "terrain";
/**
 * The Vegetation plugin's view blocked by trees toward north, north-east, east and so on round to
 * north-west: for each, the percent of sight lines blocked and the angle of a blocked one.
 */
/** The Vegetation plugin's one field of sight lines by direction (see parseRays). */
const RAYS_FIELD = "treeRays";
type Colour = [number, number, number];
/** By tier. */
const COLOURS: Colour[] = [
	[255, 214, 0],
	[255, 128, 0],
	[220, 33, 33],
	[147, 51, 234],
];
const LEGEND = ["Sticks out", "Stands out clearly", "Stands out strongly", "Landmark"];

const settings = {
	show: pluginSetting(PLUGIN_ID, "showTerrain", true),
	opacity: pluginSetting(PLUGIN_ID, "opacity", 55),
	maxKm: pluginSetting(PLUGIN_ID, "maxKm", 40),
	/** Percent of a feature a location must see to be selected with it. */
	minShare: pluginSetting(PLUGIN_ID, "minShare", 85),
};

// --- What the sidebar shows ---------------------------------------------------------------------

const EMPTY: State = {
	sightings: NO_SIGHTINGS,
	blobs: [],
	carriers: 0,
	bytes: 0,
	coverage: { checked: 0, total: 0 },
	progress: null,
	busy: false,
	message: "",
};
let state = EMPTY;
let session: Session | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

function setState(next: State) {
	const redraw = next.blobs !== state.blobs;
	state = next;
	if (redraw) {
		drawn = shapes(next.blobs);
		parts = seamGroups(next.blobs);
		overlay.redraw();
	}
	for (const listener of listeners) listener();
}

// --- The map overlay ----------------------------------------------------------------------------

/** The shapes of the stored blobs; the same list until the blobs change. */
let drawn: Shape[] = [];
/** For each feature, the ids of all its parts (a landform across a degree line is two blobs). */
let parts = new Map<string, string[]>();
const partsOf = (id: string) => parts.get(id) ?? [id];

const overlay = createMapOverlay({
	layers() {
		const alpha = Math.round(settings.opacity.get() * 2.55);
		return [
			new PolygonLayer<Shape>({
				id: `${PLUGIN_ID}-blobs`,
				data: drawn,
				getPolygon: (s) => s.polygon,
				getFillColor: (s) => [...COLOURS[s.tier], alpha],
				stroked: false,
				filled: true,
				pickable: true,
				updateTriggers: { getFillColor: alpha },
			}),
			// The chosen feature gets a white outline.
			new PolygonLayer<Shape>({
				id: `${PLUGIN_ID}-chosen`,
				data: chosen.id ? drawn.filter((s) => partsOf(chosen.id as string).includes(s.id)) : [],
				getPolygon: (s) => s.polygon,
				stroked: true,
				filled: false,
				getLineColor: [255, 255, 255, 255],
				lineWidthMinPixels: 3,
				pickable: false,
			}),
		];
	},
	// A click on a feature chooses it, and selects the locations that see it.
	onClick(info) {
		const shape = info.object as Shape | undefined;
		if (!shape?.id) return;
		// A second click on the chosen feature lets go of it and of the selection.
		if (chosen.id && partsOf(chosen.id).includes(shape.id)) void unchoose();
		else void choose(shape.id);
	},
	pointerOnObjects: true,
});

// --- The chosen feature -------------------------------------------------------------------------

/** The feature whose viewers are selected, and how many there are. */
interface Chosen {
	id: string | null;
	height: number;
	count: number;
	message: string;
}
const NONE: Chosen = { id: null, height: 0, count: 0, message: "" };
let chosen: Chosen = NONE;
const chosenListeners = new Set<() => void>();
const subscribeChosen = (listener: () => void) => {
	chosenListeners.add(listener);
	return () => chosenListeners.delete(listener);
};
function setChosen(next: Chosen) {
	chosen = next;
	overlay.redraw();
	for (const listener of chosenListeners) listener();
}

/**
 * Makes the locations that see the chosen feature at the wanted percent or more MMA's selection,
 * in place of whatever was selected. An empty answer clears the selection.
 */
async function selectViewers() {
	const id = chosen.id;
	if (!id) return;
	const blob = state.blobs.find((b) => b.i === id);
	const min = settings.minShare.get();
	const group = partsOf(id);
	const viewers = viewersOf(state.sightings, group, min);
	const top = Math.max(blob?.h ?? 0, ...group.map((p) => state.blobs.find((b) => b.i === p)?.h ?? 0));
	const name = `Sees ${top} m feature (${min}%+)`;
	try {
		await Edit.selections({ kind: "set", selections: viewers.ids.length ? [selection({ type: "Locations", locations: viewers.ids, name })] : [] });
	} catch (e) {
		console.warn(`[terrain] could not select the locations: ${e}`);
		setChosen({ ...chosen, message: `Could not select them: ${e}` });
		return;
	}
	if (chosen.id !== id) return;
	setChosen({
		...chosen,
		count: viewers.ids.length,
		message: state.sightings.ids.length
			? viewers.ids.length
				? ""
				: `No location sees it at ${min}% or more.`
			: "Nothing is known about who sees what yet: use “Find locations that see them” first.",
	});
}

/** Chooses a feature, by a click on the map or in the list. */
async function choose(id: string) {
	const blob = state.blobs.find((b) => b.i === id);
	setChosen({ id, height: blob?.h ?? 0, count: 0, message: "" });
	await selectViewers();
}

/** Lets go of the chosen feature and clears the selection it made. */
async function unchoose() {
	setChosen(NONE);
	try {
		await Edit.selections({ kind: "set", selections: [] });
	} catch (e) {
		console.warn(`[terrain] could not clear the selection: ${e}`);
	}
}

let reselect: ReturnType<typeof setTimeout> | undefined;

/** Moves the map to a landmark, with some room around small ones. */
async function goTo(landmark: Landmark) {
	const map = await waitForMapHost();
	if (!map) return;
	settings.show.set(true);
	const { south, west, north, east } = landmark.bounds;
	const roomLat = Math.max(0.04, (north - south) * 0.3);
	const roomLng = roomLat / Math.max(0.1, Math.cos((landmark.lat * Math.PI) / 180));
	const wrap = (lng: number) => lng - 360 * Math.round(lng / 360);
	map.fitBounds({
		south: south - roomLat,
		north: north + roomLat,
		west: wrap(west - roomLng),
		east: wrap(east + roomLng),
	});
}

// --- The app ------------------------------------------------------------------------------------

const app = (mapId: string | null): Host => ({
	async readPlaces(selectedOnly) {
		const selector = selectorForPick({ pick: selectedOnly ? "selection" : "all" });
		const [ids, lats, lngs] = await Query.read(selector, { kind: "columns", fields: ["id", "lat", "lng"] });
		return { ids: ids as number[], lats: lats as number[], lngs: lngs as number[] };
	},
	async readChecked() {
		const [ids] = await Query.read(has(CHECKED), { kind: "columns", fields: ["id"] });
		return ids as number[];
	},
	countPlaces: () => Query.read(selectorForPick({ pick: "all" }), { kind: "count" }),
	async readHoldings() {
		const [ids, values] = await Query.read(has(FIELD), { kind: "columns", fields: ["id", FIELD] });
		const held: Holdings = new Map();
		ids.forEach((id, i) => {
			const blobs = parseBlobs(values[i]);
			if (blobs.length) held.set(id as number, blobs);
		});
		return held;
	},
	write: (rows) => Edit.locations({ kind: "map", id: mapId }, rows),
	findBlobs: (input, onLine, signal) =>
		sidecar.request<Line>(PLUGIN_ID, "blobs", input, { onLine, signal, onLog: (line) => console.info(`[terrain] ${line}`) }),
	async readCovers(selectedOnly) {
		const selector = selectorForPick({ pick: selectedOnly ? "selection" : "all" });
		const base = ["id", "lat", "lng"];
		let columns: unknown[][];
		try {
			// What the Vegetation plugin stored, where it has been run.
			columns = await Query.read(selector, { kind: "columns", fields: [...base, "treeCover", "canopyHeight", "builtUpCover", RAYS_FIELD] });
		} catch (e) {
			// An older Vegetation plugin has no tree heights by direction: read what it has.
			console.info(`[terrain] no sight lines by direction to read: ${e}`);
			try {
				columns = await Query.read(selector, { kind: "columns", fields: [...base, "treeCover", "canopyHeight", "builtUpCover"] });
			} catch (e2) {
				console.info(`[terrain] no vegetation values to read: ${e2}`);
				columns = await Query.read(selector, { kind: "columns", fields: base });
			}
		}
		const [ids, lats, lngs] = columns as [number[], number[], number[]];
		const number = (column: unknown[] | undefined, i: number) => {
			const v = column?.[i];
			return typeof v === "number" && Number.isFinite(v) ? v : null;
		};
		const covers: Cover[] = ids.map((_, i) => {
			return {
				treeCover: number(columns[3], i),
				canopyHeight: number(columns[4], i),
				builtUp: number(columns[5], i),
				// Used only where all eight directions are there.
				rays: parseRays(columns[6]?.[i]),
			};
		});
		return { places: { ids, lats, lngs }, covers };
	},
	async readSightings() {
		const [ids, lats, lngs, values] = await Query.read(has(SEES), { kind: "columns", fields: ["id", "lat", "lng", SEES] });
		const found: Sightings = { ids: [], lats: [], lngs: [], links: [] };
		(ids as number[]).forEach((id, i) => {
			const links = parseLinks(values[i]);
			if (!links) return;
			found.ids.push(id);
			found.lats.push((lats as number[])[i]);
			found.lngs.push((lngs as number[])[i]);
			found.links.push(links);
		});
		return found;
	},
	findSight: (input, onLine, signal) =>
		sidecar.request<Line>(PLUGIN_ID, "sight", input, { onLine, signal, onLog: (line) => console.info(`[terrain] ${line}`) }),
	warn: (message) => console.warn(`[terrain] ${message}`),
});

// --- Sidebar ------------------------------------------------------------------------------------

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** What `"terrain":1,` adds to one location in the map file. */
const MARK_BYTES = 12;

/** Rounded down, so only a finished job reads 100 %. */
const percent = (done: number, total: number) => (total ? Math.floor((100 * done) / total) : 0);

const Bar = ({ done, total, label }: { done: number; total: number; label: string }) => (
	<div>
		<progress style={{ width: "100%" }} max={Math.max(1, total)} value={done} />
		<div>{`${percent(done, total)}% ${label} (${done.toLocaleString()} of ${total.toLocaleString()})`}</div>
	</div>
);

const Swatch = ({ colour, label }: { colour: Colour; label: string }) => (
	<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
		<span style={{ width: 12, height: 12, borderRadius: 3, background: `rgb(${colour.join(",")})` }} />
		<span>{label}</span>
	</div>
);

const coordinates = (lat: number, lng: number) =>
	`${Math.abs(lat).toFixed(2)}° ${lat < 0 ? "S" : "N"}, ${Math.abs(lng).toFixed(2)}° ${lng < 0 ? "W" : "E"}`;

function LandmarkList({ blobs }: { blobs: State["blobs"] }) {
	const all = useMemo(() => landmarks(blobs), [blobs]);
	const [onlyInView, setOnlyInView] = useState(false);
	const [view, setView] = useState<ReturnType<MapHost["getBounds"]>>(null);

	// Follow the map while the filter needs it.
	useEffect(() => {
		if (!onlyInView) return;
		return MMA.MapHost.each((map) => {
			setView(map.getBounds());
			return map.on("idle", () => setView(map.getBounds()));
		});
	}, [onlyInView]);

	const list =
		onlyInView && view
			? all.filter(
					(l) =>
						l.lat >= view.south &&
						l.lat <= view.north &&
						// A view across the antimeridian has its west edge east of its east edge.
						(view.west <= view.east
							? l.lng >= view.west && l.lng <= view.east
							: l.lng >= view.west || l.lng <= view.east),
				)
			: all;

	return (
		<Section title={`Landmarks (${list.length})`}>
			<SwitchRow label="Only in the current view" checked={onlyInView} onChange={setOnlyInView} />
			{!list.length && <p style={{ opacity: 0.7 }}>{all.length ? "None in view." : "No purple landmarks found yet."}</p>}
			<div className="terrain-landmarks">
				{list.map((l) => (
					<Button
						key={l.id}
						style={{ display: "flex", gap: 8, width: "100%", textAlign: "left" }}
						onClick={() => {
							void goTo(l);
							void choose(l.id);
						}}
					>
						<strong>{`${l.height} m`}</strong>
						<span>{coordinates(l.lat, l.lng)}</span>
					</Button>
				))}
			</div>
		</Section>
	);
}

function TerrainSidebar({ onClose }: { onClose: () => void }) {
	const [show, setShow] = settings.show.use();
	const [opacity, setOpacity] = settings.opacity.use();
	const [maxKm, setMaxKm] = settings.maxKm.use();
	const [minShare, setMinShare] = settings.minShare.use();
	const now = useSyncExternalStore(subscribe, () => state);
	const picked = useSyncExternalStore(subscribeChosen, () => chosen);

	const picker = useSelectorPick();
	const hasSelection = picker.selectionCount > 0;
	// Follow the selection: selecting an area narrows the search to it, clearing it widens it
	// again. In between, the user's own choice in the picker stands.
	useEffect(() => {
		picker.setChoice({ pick: hasSelection ? "selection" : "all" });
	}, [hasSelection]);
	const selectedOnly = picker.choice.pick === "selection";
	const count = selectedOnly ? picker.selectionCount : picker.allCount;

	return (
		<Sidebar title="Terrain" onBack={onClose} className="terrain-sidebar">
			<Section title="Terrain view">
				<SwitchRow label="Show on map" checked={show} onChange={setShow} />
				<Field label="Opacity">
					<Slider min={15} max={90} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} format={(v) => `${v}%`} />
				</Field>
				{COLOURS.map((colour, tier) => (
					<Swatch key={LEGEND[tier]} colour={colour} label={LEGEND[tier]} />
				))}
			</Section>
			<Section title="Find features">
				<Bar done={now.coverage.checked} total={now.coverage.total} label="of locations checked" />
				<Field label="Search around">
					<SelectorPicker ctl={picker} />
				</Field>
				<Field label="Search up to">
					<Slider min={10} max={80} step={5} value={maxKm} onChange={(e) => setMaxKm(Number(e.target.value))} format={(v) => `${v} km`} />
				</Field>
				{now.busy ? (
					<Button onClick={() => session?.cancel()}>Cancel</Button>
				) : (
					<Button variant="primary" disabled={!count} onClick={() => void session?.find(settings.maxKm.get(), selectedOnly)}>
						{`Find around ${count.toLocaleString()} ${selectedOnly ? "selected " : ""}locations`}
					</Button>
				)}
				{now.progress && <Bar done={now.progress[0]} total={now.progress[1]} label="of map tiles searched" />}
				{now.message && <p>{now.message}</p>}
				<p style={{ opacity: 0.7 }}>
					Searching all locations replaces the stored features. Searching a selection only adds to them.
				</p>
			</Section>
			<Section title="Who sees them">
				<p>{`${now.sightings.ids.length.toLocaleString()} locations are stored with features they see.`}</p>
				<p style={{ opacity: 0.7 }}>
					Works out which of the found features each location can see, over the terrain. With the Vegetation plugin's values on
					the locations, trees and buildings beside the road count against it.
				</p>
				{now.busy ? (
					<Button onClick={() => session?.cancel()}>Cancel</Button>
				) : (
					<Button
						disabled={!count || !now.blobs.length}
						onClick={() => void session?.sight(settings.maxKm.get(), selectedOnly)}
					>
						{`Find who sees them, around ${count.toLocaleString()} ${selectedOnly ? "selected " : ""}locations`}
					</Button>
				)}
				<Field label="Select locations at least this sure to see a feature">
					<Slider
						min={40}
						max={100}
						step={5}
						value={minShare}
						onChange={(e) => {
							const value = Number(e.target.value);
							setMinShare(value);
							clearTimeout(reselect);
							// The selector is rebuilt once the slider has stopped.
							reselect = setTimeout(() => void selectViewers(), 300);
						}}
						format={(v) => `${v}%`}
					/>
				</Field>
				{picked.id ? (
					<>
						<p>{`Chosen: the ${picked.height} m feature. ${picked.count.toLocaleString()} locations selected.`}</p>
						{picked.message && <p>{picked.message}</p>}
						<Button onClick={() => void selectViewers()}>Select them again</Button>
						<Button onClick={() => setChosen(NONE)}>Stop choosing</Button>
					</>
				) : (
					<p style={{ opacity: 0.7 }}>
						Click a feature on the map, or in the landmark list, to select the locations that see it.
					</p>
				)}
			</Section>
			<LandmarkList blobs={now.blobs} />
			<Section title="Map data">
				<p>
					{now.blobs.length
						? `${now.blobs.length.toLocaleString()} features, stored on ${now.carriers.toLocaleString()} locations (${size(now.bytes)} in the map).`
						: "No terrain features stored in this map."}
				</p>
				{now.coverage.checked > 0 && (
					<p>{`Checked marks add about ${size(now.coverage.checked * MARK_BYTES)} more.`}</p>
				)}
				<p style={{ opacity: 0.7 }}>
					After deleting locations, features move to others by themselves; undoing such a deletion takes two Undo
					steps.
				</p>
				<Button disabled={now.busy || (!now.blobs.length && !now.coverage.checked)} onClick={() => void session?.clear()}>
					Remove terrain data
				</Button>
			</Section>
		</Sidebar>
	);
}

// --- Lifecycle ----------------------------------------------------------------------------------

/** Called when a map opens; the returned cleanup runs when it closes. */
function activate() {
	registerPluginFieldDefs({
		[FIELD]: { type: "array", label: "Terrain features (internal)", values: null, comparison: null },
		[CHECKED]: { type: "number", label: "Terrain checked", values: null, comparison: null },
		[SEES]: { type: "array", label: "Terrain features seen (internal)", values: null, comparison: null },
	});
	const current = createSession(app(MMA.Store.get().mapId), setState);
	session = current;
	overlay.show(settings.show.get());

	let timer: ReturnType<typeof setTimeout> | undefined;
	const unsubscribe = [
		on("store:change", (e) => {
			if (!e.added.length && !e.updated.length && !e.removed.length) return;
			// At once, while the deleted carriers are still known.
			if (e.removed.length) current.removed(e.removed);
			clearTimeout(timer);
			timer = setTimeout(() => void current.sync(), 700);
		}),
		settings.show.on((visible) => overlay.show(visible)),
		settings.opacity.on(() => overlay.redraw()),
	];
	void current.sync();

	return () => {
		for (const off of unsubscribe) off();
		clearTimeout(timer);
		clearTimeout(reselect);
		current.close();
		session = null;
		overlay.show(false);
		setState(EMPTY);
		setChosen(NONE);
	};
}

registerPlugin({ activate, sidebar: TerrainSidebar });

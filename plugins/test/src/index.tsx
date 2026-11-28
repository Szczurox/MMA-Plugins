// Test: capability probe for the Terrain plan (PLAN.md §8.5). Targets MMA 0.10.x.
//
// The sidebar (own plugin menu item) runs each check and shows the result, since MMA has no
// plugin devtools. Every API is feature-detected: a missing one is reported, never thrown.

import { useEffect, useState } from "react";

const M = MMA as any;
const { registerPlugin, registerProvider, registerEnrichFields } = M;
const ui = M.ui ?? {};
const Sidebar = ui.Sidebar;
const Section = ui.Section;
const Btn = ui.Button ?? "button";

const PLUGIN_ID = "test";
const FIELD = { key: "example", label: "Example" };

// A payload shaped like the Terrain feature catalogue: nested objects, arrays, numbers.
const SAMPLE = {
	v: 1,
	features: {
		f_qgx4m2c: {
			type: "monolith",
			summit: [-25.34449, 131.03688],
			rise: 340,
			outline: [131.0213, -25.3378, 131.0459, -25.3402, 131.0401, -25.3511, 131.0213, -25.3378],
		},
	},
};

// ---------- results shown in the sidebar ----------

type Result = { ok: boolean | null; text: string };
const results: Record<string, Result> = {};
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
function report(key: string, ok: boolean | null, text: string) {
	results[key] = { ok, text: `${new Date().toLocaleTimeString()}  ${text}` };
	notify();
}
const show = (v: unknown) => {
	try {
		return JSON.stringify(v);
	} catch {
		return String(v);
	}
};

// ---------- probe 3: event log, recording from activation on ----------

const eventLog: string[] = [];
const eventCounts: Record<string, number> = {};
function logEvent(line: string) {
	eventLog.unshift(`${new Date().toLocaleTimeString()}  ${line}`);
	eventLog.length = Math.min(eventLog.length, 40);
	notify();
}
// Frequent events are counted, not listed, so they can't push store:change out of the log.
const COUNTED = new Set(["jobs:changed", "bulkruns:changed"]);
function countEvent(name: string) {
	eventCounts[name] = (eventCounts[name] ?? 0) + 1;
	notify();
}
const WATCHED = ["store:change", "jobs:changed", "bulkruns:changed", "map:saved", "map-storage:changed"];
function watchEvents(): () => void {
	if (typeof M.on !== "function") {
		logEvent("MMA.on missing: no events can be watched");
		return () => {};
	}
	const offs: (() => void)[] = [];
	for (const name of WATCHED) {
		try {
			offs.push(
				M.on(name, (e: any) => {
					if (COUNTED.has(name)) return countEvent(name);
					if (name === "store:change" && e) {
						const n = (k: string) => (Array.isArray(e[k]) ? e[k].length : "?");
						logEvent(`store:change added ${n("added")} updated ${n("updated")} removed ${n("removed")} keys ${show(Object.keys(e))}`);
					} else logEvent(name);
				}),
			);
		} catch (err) {
			logEvent(`cannot watch ${name}: ${err}`);
		}
	}
	return () => offs.forEach((off) => off?.());
}

// ---------- probe 1: map-level metadata ----------

async function writeMapStorage() {
	if (typeof M.mapStorage !== "function") return report("p1a", false, "MMA.mapStorage is missing");
	try {
		const store = M.mapStorage(PLUGIN_ID);
		await store.set("catalogue", { ...SAMPLE, writtenAt: new Date().toISOString() });
		const back = store.get("catalogue", null);
		report("p1a", !!back, `wrote and read back: ${show(back).slice(0, 160)}… keys: ${show(store.keys?.())}`);
	} catch (e) {
		report("p1a", false, `mapStorage write failed: ${e}`);
	}
}

function readMapStorage() {
	if (typeof M.mapStorage !== "function") return report("p1b", false, "MMA.mapStorage is missing");
	try {
		const store = M.mapStorage(PLUGIN_ID);
		const v = store.get("catalogue", null);
		report("p1b", v ? true : false, v ? `found: ${show(v).slice(0, 200)}…` : "nothing stored for this map");
	} catch (e) {
		report("p1b", false, `mapStorage read failed: ${e}`);
	}
}

async function writeMapExtra() {
	if (typeof M.Edit?.meta !== "function") return report("p1c", false, "MMA.Edit.meta is missing");
	try {
		await M.Edit.meta({ extra: { terrainProbe: { ...SAMPLE, writtenAt: new Date().toISOString() } } });
		report("p1c", null, "Edit.meta resolved. Save, export the map and look for \"terrainProbe\" under the top-level extra; also check the map's fields and tags survived.");
	} catch (e) {
		report("p1c", false, `Edit.meta failed: ${e}`);
	}
}

// Probe 1d: the low-level commands Edit.meta wraps. Read the current map's extra with
// cmd.storeListMaps, merge a probe key in, write it back with cmd.storeUpdateMapMeta, read again.
function currentMapId(): string | null {
	try {
		return M.Store?.get?.().mapId ?? M.getCurrentMap?.()?.id ?? null;
	} catch {
		return null;
	}
}

async function readMeta(): Promise<any | null> {
	const id = currentMapId();
	if (!id) return null;
	const maps = await M.cmd.storeListMaps();
	return (maps ?? []).find((m: any) => m.id === id) ?? null;
}

async function cmdReadExtra() {
	if (typeof M.cmd?.storeListMaps !== "function") return report("p1d", false, "MMA.cmd.storeListMaps is missing");
	try {
		const meta = await readMeta();
		if (!meta) return report("p1d", false, `no metadata found for the open map (map id ${currentMapId()})`);
		report(
			"p1d",
			true,
			`map ${meta.id}: extra keys ${show(Object.keys(meta.extra ?? {}))}; terrainProbe ${meta.extra?.terrainProbe ? "PRESENT" : "absent"}; settings.pluginData ${show(meta.settings?.pluginData ?? null).slice(0, 120)}`,
		);
	} catch (e) {
		report("p1d", false, `storeListMaps failed: ${e}`);
	}
}

async function cmdWriteExtra() {
	if (typeof M.cmd?.storeUpdateMapMeta !== "function") return report("p1e", false, "MMA.cmd.storeUpdateMapMeta is missing");
	if (typeof M.cmd?.storeListMaps !== "function") return report("p1e", false, "MMA.cmd.storeListMaps is missing (needed to merge safely)");
	try {
		const meta = await readMeta();
		if (!meta) return report("p1e", false, `no metadata found for the open map (map id ${currentMapId()})`);
		const extra = { ...(meta.extra ?? {}), terrainProbe: { ...SAMPLE, writtenAt: new Date().toISOString() } };
		// 0.10.8 rejected a partial patch (it read patch.scoreBounds), so send the whole metadata
		// object as read, minus the server-owned counters, with only `extra` changed.
		// storeListMaps on 0.10.8 may not return scoreBounds; the open map's details in the store do.
		const { locationCount: _lc, pending: _p, createdAt: _c, updatedAt: _u, lastOpenedAt: _o, ...full } = meta;
		const details = M.Store?.get?.().map ?? {};
		const payload = { ...details, ...full, scoreBounds: full.scoreBounds ?? details.scoreBounds, id: meta.id, extra };
		// 0.10.8 threw "reading 'scoreBounds' of undefined" even with scoreBounds in the object, so the
		// signature probably differs. Try the plausible shapes in turn and log which one is accepted.
		const shapes: [string, unknown[]][] = [
			["(id, {extra})", [meta.id, { extra }]],
			["(id, full)", [meta.id, payload]],
			["({id, patch:{extra}})", [{ id: meta.id, patch: { extra } }]],
			["(full)", [payload]],
		];
		let accepted: string | null = null;
		for (const [label, args] of shapes) {
			try {
				await M.cmd.storeUpdateMapMeta(...args);
				logEvent(`storeUpdateMapMeta ${label}: accepted`);
				accepted = label;
				break;
			} catch (err) {
				logEvent(`storeUpdateMapMeta ${label}: ${err}`);
			}
		}
		if (!accepted) return report("p1e", false, "no call shape accepted; see Events for each error");
		const after = await readMeta();
		const kept = Object.keys(meta.extra ?? {}).every((k) => k in (after?.extra ?? {}));
		report(
			"p1e",
			!!after?.extra?.terrainProbe && kept,
			`shape ${accepted}; after write: extra keys ${show(Object.keys(after?.extra ?? {}))}; terrainProbe ${after?.extra?.terrainProbe ? "PRESENT" : "absent"}; existing keys kept: ${kept}`,
		);
	} catch (e) {
		report("p1e", false, `storeUpdateMapMeta failed: ${e}`);
	}
}

// Probe 1f: map extra.fields is exported and setUserFieldDefs writes it. Does a field definition
// keep an extra property (the catalogue) through save and export?
async function fieldDefCarrier() {
	if (typeof M.setUserFieldDefs !== "function") return report("p1f", false, "MMA.setUserFieldDefs is missing");
	try {
		const meta = typeof M.cmd?.storeListMaps === "function" ? await readMeta() : null;
		const current = meta?.extra?.fields ?? M.Store?.get?.().fieldDefs ?? {};
		// Unknown properties were dropped, but `labels` (value -> text) is kept, so the catalogue
		// rides in it: one entry per feature id, the text being that feature's JSON.
		const entry = JSON.stringify(SAMPLE.features.f_qgx4m2c);
		const carrier = {
			type: "string",
			label: "Terrain catalogue (probe)",
			values: ["f_qgx4m2c"],
			labels: { f_qgx4m2c: entry },
			comparison: null,
			terrainCatalogue: { ...SAMPLE, writtenAt: new Date().toISOString() },
		};
		await M.setUserFieldDefs({ ...current, terrainProbeField: carrier });
		const after = typeof M.cmd?.storeListMaps === "function" ? await readMeta() : null;
		const def = after?.extra?.fields?.terrainProbeField;
		const labels = def?.labels;
		const kept = Array.isArray(labels) ? labels.find((p: any) => p?.[0] === "f_qgx4m2c")?.[1] : labels?.f_qgx4m2c;
		report(
			"p1f",
			def ? kept === entry : null,
			after
				? `field def ${def ? "present" : "absent"}; extra property ${def?.terrainCatalogue ? "KEPT" : "dropped"}; labels carrier ${kept === entry ? "KEPT intact" : kept ? "changed" : "dropped"} (${show(labels).slice(0, 120)}); field count before ${Object.keys(current).length}, after ${Object.keys(after.extra?.fields ?? {}).length}`
				: "setUserFieldDefs resolved; can't read back, check the export for terrainProbeField",
		);
	} catch (e) {
		report("p1f", false, `setUserFieldDefs failed: ${e}`);
	}
}

// ---------- probe 2: UI -> sidecar ----------

// The first run exited 1 with no output, so this captures the sidecar's stderr and tries the
// payload both as a value and as JSON text.
async function sidecarDirect() {
	if (typeof M.sidecar?.request !== "function") return report("p2a", false, "MMA.sidecar.request is missing");
	const rows = [{ id: 1, lat: 10, lng: 20 }];
	const attempts: string[] = [];
	for (const [label, payload] of [["value", rows], ["JSON text", JSON.stringify(rows)]] as const) {
		const lines: unknown[] = [];
		const logs: string[] = [];
		try {
			const res = await M.sidecar.request(PLUGIN_ID, "run", payload, {
				onLine: (item: unknown) => lines.push(item),
				onLog: (line: string) => logs.push(line),
			});
			attempts.push(`[${label}] lines ${show(lines)} result ${show(res)} stderr ${show(logs)}`);
			if (lines.length > 0) return report("p2a", true, attempts.join("\n"));
		} catch (e) {
			attempts.push(`[${label}] failed: ${e}  lines ${show(lines)}  stderr ${show(logs)}`);
		}
	}
	report("p2a", false, attempts.join("\n"));
}

async function sidecarViaQuery() {
	if (typeof M.Procedure?.query !== "function") return report("p2b", false, "MMA.Procedure.query is missing");
	const spec = typeof M.Provider?.list === "function" ? M.Provider.list().find((p: any) => p.id === PLUGIN_ID)?.procedure : null;
	if (!spec) return report("p2b", false, "own provider spec not found via MMA.Provider.list()");
	try {
		const res = await M.Procedure.query(spec, { ping: 1 });
		report("p2b", !!res?.ok, `query returned: ${show(res)}`);
	} catch (e) {
		report("p2b", false, `Procedure.query failed: ${e}`);
	}
}

// ---------- sidebar ----------

const APIS: [string, () => unknown][] = [
	["MMA.mapStorage", () => M.mapStorage],
	["MMA.Edit.meta", () => M.Edit?.meta],
	["MMA.sidecar.request", () => M.sidecar?.request],
	["MMA.Procedure.query", () => M.Procedure?.query],
	["MMA.Provider.run", () => M.Provider?.run],
	["MMA.on", () => M.on],
	["MMA.waitForMapHost", () => M.waitForMapHost],
	["MMA.fetchColumns", () => M.fetchColumns],
	["MMA.cmd.storeListMaps", () => M.cmd?.storeListMaps],
	["MMA.cmd.storeUpdateMapMeta", () => M.cmd?.storeUpdateMapMeta],
	["MMA.setUserFieldDefs", () => M.setUserFieldDefs],
];

function Line({ id }: { id: string }) {
	const r = results[id];
	if (!r) return <div style={{ opacity: 0.6 }}>not run yet</div>;
	const mark = r.ok === true ? "✔" : r.ok === false ? "✘" : "…";
	return <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", fontSize: 12 }}>{`${mark} ${r.text}`}</div>;
}

function Probe({ id, label, run }: { id: string; label: string; run: () => unknown }) {
	return (
		<div style={{ margin: "8px 0" }}>
			<Btn onClick={() => void run()}>{label}</Btn>
			<Line id={id} />
		</div>
	);
}

function Box({ title, children }: { title: string; children: any }) {
	return Section ? <Section title={title}>{children}</Section> : (
		<div>
			<h4>{title}</h4>
			{children}
		</div>
	);
}

function ProbeSidebar({ onClose }: { onClose: () => void }) {
	const [, setTick] = useState(0);
	useEffect(() => {
		const l = () => setTick((t) => t + 1);
		listeners.add(l);
		return () => void listeners.delete(l);
	}, []);
	const body = (
		<>
			<Box title="APIs present">
				{APIS.map(([name, get]) => (
					<div key={name} style={{ fontSize: 12 }}>{`${typeof get() === "function" ? "✔" : "✘"} ${name}`}</div>
				))}
			</Box>
			<Box title="1. Map-level metadata">
				<Probe id="p1a" label="Write catalogue with mapStorage" run={writeMapStorage} />
				<Probe id="p1b" label="Read catalogue from mapStorage" run={readMapStorage} />
				<Probe id="p1c" label="Write extra.terrainProbe with Edit.meta (throwaway map only)" run={writeMapExtra} />
				<Probe id="p1d" label="Read map extra with cmd.storeListMaps" run={cmdReadExtra} />
				<Probe id="p1e" label="Merge extra.terrainProbe with cmd.storeUpdateMapMeta (throwaway map only)" run={cmdWriteExtra} />
				<Probe id="p1f" label="Carry catalogue in a field definition with setUserFieldDefs (throwaway map only)" run={fieldDefCarrier} />
			</Box>
			<Box title="2. UI → sidecar">
				<Probe id="p2a" label="Call sidecar with MMA.sidecar.request" run={sidecarDirect} />
				<Probe id="p2b" label="Call sidecar inside Procedure.query" run={sidecarViaQuery} />
			</Box>
			<Box title="3. Events (newest first)">
				<div style={{ fontSize: 12 }}>{`counted: ${show(eventCounts)}`}</div>
				{eventLog.length === 0 ? <div style={{ opacity: 0.6 }}>no events yet</div> : eventLog.map((l, i) => (
					<div key={i} style={{ fontSize: 12 }}>{l}</div>
				))}
			</Box>
		</>
	);
	return Sidebar ? <Sidebar title="Test probes" onBack={onClose}>{body}</Sidebar> : body;
}

registerPlugin({
	sidebar: ProbeSidebar,
	activate() {
		const stop = watchEvents();
		registerEnrichFields([FIELD]);
		registerProvider({
			id: PLUGIN_ID,
			label: "Test",
			// MMA 0.10.x field shape: untyped on purpose.
			fieldDefs: {
				[FIELD.key]: { type: "number", label: FIELD.label, values: null, labels: null, comparison: null },
			},
			procedure: { entry: "procedure.js", batch: { mode: "chunk", size: 1000 } },
		});
		return stop;
	},
});

// Finding, saving and healing blobs on the open map. It talks to the app through `Host`, so it
// can be tested without MMA.

import { assign, changeRows, healRows, markRows, parseBlobs, storedBytes, uniqueBlobs } from "./blobs";
import type { Holdings, Places, Row, TerrainBlob } from "./blobs";
import { linkRows, linksFor, NO_SIGHTINGS, onOpenLand, placesForSidecar, targetsOf } from "./sight";
import type { Cover, Links, Sightings } from "./sight";

/** One line from the sidecar's `blobs` or `sight` command. */
export interface Line {
	blob?: unknown;
	/** `sight`: for each location answered, its features as [index, percent, tenths of a degree up, bearing]. */
	r?: [number, [number, number, number, number?][]][];
	progress?: [number, number];
	warn?: string;
	done?: { tiles?: number; failed: number; blobs?: number; places?: number };
}

/** How many of the map's locations a search has covered. */
export interface Coverage {
	checked: number;
	total: number;
}

export interface Host {
	/** All locations, or only the selected ones. */
	readPlaces(selectedOnly?: boolean): Promise<Places>;
	/** The ids of the locations carrying the checked mark. */
	readChecked(): Promise<number[]>;
	countPlaces(): Promise<number>;
	/** Every location that stores blobs. */
	readHoldings(): Promise<Holdings>;
	/** One undoable edit. */
	write(rows: Row[]): Promise<unknown>;
	findBlobs(
		input: { points: [number, number][]; maxKm: number },
		onLine: (line: Line) => void,
		signal: AbortSignal,
	): Promise<unknown>;
	/** The locations (all or the selected) with what the Vegetation plugin knows around each. */
	readCovers(selectedOnly: boolean): Promise<{ places: Places; covers: Cover[] }>;
	/** Every location that stores features it sees. */
	readSightings(): Promise<Sightings>;
	findSight(
		input: { places: [number, number, number][]; targets: { h: number; s: [number, number][] }[]; maxKm: number; open: number[] },
		onLine: (line: Line) => void,
		signal: AbortSignal,
	): Promise<unknown>;
	warn(message: string): void;
}

export interface State {
	/** Locations and the features they see. */
	sightings: Sightings;
	blobs: TerrainBlob[];
	carriers: number;
	bytes: number;
	coverage: Coverage;
	/** Tiles done and in all, while finding. */
	progress: [number, number] | null;
	busy: boolean;
	message: string;
}

/** The locations' positions, one per ~1 km square: all the sidecar needs. */
export function thin(places: Places): [number, number][] {
	const seen = new Map<string, [number, number]>();
	for (let i = 0; i < places.ids.length; i++) {
		const lat = places.lats[i];
		const lng = places.lngs[i];
		if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
		const key = `${Math.round(lat * 100)},${Math.round(lng * 100)}`;
		if (!seen.has(key)) seen.set(key, [lat, lng]);
	}
	return [...seen.values()];
}

export function createSession(host: Host, onState: (state: State) => void) {
	let held: Holdings = new Map();
	let state: State = {
		sightings: NO_SIGHTINGS,
		blobs: [],
		carriers: 0,
		bytes: 0,
		coverage: { checked: 0, total: 0 },
		progress: null,
		busy: false,
		message: "",
	};
	/** Blobs whose carrier was deleted and that are not yet rehomed. */
	let orphans: TerrainBlob[] = [];
	let removals = 0;
	let closed = false;
	let abort: AbortController | null = null;
	// Reads and writes run one at a time.
	let queue: Promise<unknown> = Promise.resolve();

	const publish = (change: Partial<State>) => {
		if (closed) return;
		state = { ...state, ...change };
		onState(state);
	};
	const readCoverage = async (): Promise<Coverage> => ({
		checked: (await host.readChecked()).length,
		total: await host.countPlaces(),
	});
	const adopt = (next: Holdings, coverage: Coverage, sightings: Sightings) => {
		held = next;
		publish({ blobs: uniqueBlobs(held), carriers: held.size, bytes: storedBytes(held), coverage, sightings });
	};
	const refresh = async () => adopt(await host.readHoldings(), await readCoverage(), await host.readSightings());
	const enqueue = (task: () => Promise<void>) => {
		const result = queue.then(() => (closed ? undefined : task()));
		queue = result.catch((e) => {
			host.warn(String(e));
			publish({ message: String(e) });
		});
		return queue as Promise<void>;
	};

	/** Re-reads the stored blobs, first rehoming any that went with deleted locations. */
	const sync = () =>
		enqueue(async () => {
			const lost = orphans;
			orphans = [];
			const before = removals;
			let current = await host.readHoldings();
			if (lost.length) {
				try {
					const rows = healRows(lost, current, await host.readPlaces());
					if (rows.length && !closed) {
						await host.write(rows);
						current = await host.readHoldings();
					}
				} catch (e) {
					// Try again at the next sync.
					orphans.push(...lost);
					throw e;
				}
			}
			const coverage = await readCoverage();
			const sightings = await host.readSightings();
			// A deletion during the read must still find its carrier in `held`.
			if (removals === before) adopt(current, coverage, sightings);
		});

	return {
		get state() {
			return state;
		},
		sync,
		/**
		 * Call at once for every deletion. Only a deletion may heal: healing on other changes
		 * would redo itself after Undo, and the user could never undo past it.
		 */
		removed(ids: number[]) {
			removals++;
			for (const id of ids) orphans.push(...(held.get(id) ?? []));
		},
		cancel() {
			abort?.abort();
		},
		/**
		 * Searches around every location, or only the selected ones. A search of all replaces
		 * what is stored; a search of a selection adds to it and leaves the rest alone.
		 */
		async find(maxKm: number, selectedOnly = false) {
			if (state.busy) return;
			const controller = new AbortController();
			abort = controller;
			publish({ busy: true, progress: null, message: "Reading locations…" });
			try {
				// Taken now: the selection may change while the search runs.
				const scope = await host.readPlaces(selectedOnly);
				const points = thin(scope);
				if (!points.length) {
					publish({ message: selectedOnly ? "No locations are selected." : "The map has no locations." });
					return;
				}
				const found: TerrainBlob[] = [];
				let done: Line["done"];
				let warning = "";
				publish({ message: "Finding terrain features…" });
				await host.findBlobs(
					{ points, maxKm },
					(line) => {
						if (line.blob) found.push(...parseBlobs([line.blob]));
						if (line.progress) publish({ progress: line.progress });
						if (line.warn) {
							warning = line.warn;
							host.warn(line.warn);
						}
						if (line.done) done = line.done;
					},
					controller.signal,
				);
				if (controller.signal.aborted || closed) {
					publish({ message: "Cancelled. Nothing was changed." });
					return;
				}
				if (!done) throw new Error("The helper stopped early. Nothing was changed.");
				const failed = done.failed;
				await enqueue(async () => {
					const current = await host.readHoldings();
					// Outside a selection, or with tiles missing, what is stored must stay.
					const all = failed || selectedOnly ? [...uniqueBlobs(current), ...found] : found;
					const everyone = await host.readPlaces();
					let rows = changeRows(current, assign(all, everyone));
					// With tiles missing, nothing counts as checked.
					if (!failed) {
						const marked = new Set(await host.readChecked());
						const present = new Set(everyone.ids);
						rows = markRows(
							rows,
							scope.ids.filter((id) => present.has(id) && !marked.has(id)),
							1,
						);
					}
					if (closed) return;
					// One edit, so one Undo takes back the whole search.
					if (rows.length) await host.write(rows);
					await refresh();
					publish({
						message: failed
							? `${failed} map tiles failed (${warning}). Earlier features were kept; run it again.`
							: `Found ${found.length} features around ${scope.ids.length} locations.`,
					});
				});
			} catch (e) {
				host.warn(String(e));
				publish({ message: controller.signal.aborted ? "Cancelled. Nothing was changed." : String(e) });
			} finally {
				publish({ busy: false, progress: null });
			}
		},
		/**
		 * Works out which locations see which of the stored features, for every location or only the
		 * selected ones, and stores the likeliest on each. Needs the features found first.
		 */
		async sight(maxKm: number, selectedOnly = false) {
			if (state.busy) return;
			const blobs = state.blobs;
			if (!blobs.length) {
				publish({ message: "Find features first." });
				return;
			}
			const controller = new AbortController();
			abort = controller;
			publish({ busy: true, progress: null, message: "Reading locations…" });
			try {
				const { places, covers } = await host.readCovers(selectedOnly);
				if (!places.ids.length) {
					publish({ message: selectedOnly ? "No locations are selected." : "The map has no locations." });
					return;
				}
				const answers = new Map<number, [number, number, number, number?][]>();
				let done: Line["done"];
				let warning = "";
				publish({ message: "Tracing sight lines…" });
				await host.findSight(
					{
						places: placesForSidecar(places),
						targets: targetsOf(blobs),
						maxKm,
						// Locations with no forest around: the data's middle pixel is their ground.
						open: places.ids.filter((_, i) => onOpenLand(covers[i])),
					},
					(line) => {
						for (const [id, seen] of line.r ?? []) answers.set(id, seen);
						if (line.progress) publish({ progress: line.progress });
						if (line.warn) {
							warning = line.warn;
							host.warn(line.warn);
						}
						if (line.done) done = line.done;
					},
					controller.signal,
				);
				if (controller.signal.aborted || closed) {
					publish({ message: "Cancelled. Nothing was changed." });
					return;
				}
				if (!done) throw new Error("The helper stopped early. Nothing was changed.");
				const failed = done.failed;
				await enqueue(async () => {
					const present = new Set((await host.readPlaces()).ids);
					const next = new Map<number, Links | null>();
					let covered = 0;
					let traced = 0;
					for (let i = 0; i < places.ids.length; i++) {
						const answer = answers.get(places.ids[i]);
						if (!answer || !present.has(places.ids[i])) continue;
						const cover = covers[i];
						if (cover.treeCover !== null || cover.builtUp !== null) covered++;
						if (cover.rays) traced++;
						next.set(places.ids[i], linksFor(answer, blobs, cover));
					}
					const stored = await host.readSightings();
					const current = new Map(stored.ids.map((id, i) => [id, stored.links[i]]));
					const rows = linkRows(next, current);
					if (closed) return;
					if (rows.length) await host.write(rows);
					await refresh();
					const seeing = [...next.values()].filter(Boolean).length;
					publish({
						message:
							(failed ? `${failed} locations could not be checked (${warning}); run it again. ` : "") +
							`${seeing.toLocaleString()} of ${next.size.toLocaleString()} locations see a feature. ` +
							(covered
								? `Vegetation data was used on ${covered.toLocaleString()}` +
									(traced
										? `, trees along the sight lines on ${traced.toLocaleString()}.`
										: ', but none has the trees-by-direction field: enrich with "Trees in the way of the view" ticked.')
								: "No Vegetation data on these locations, so trees and buildings are not counted."),
					});
				});
			} catch (e) {
				host.warn(String(e));
				publish({ message: controller.signal.aborted ? "Cancelled. Nothing was changed." : String(e) });
			} finally {
				publish({ busy: false, progress: null });
			}
		},
		/** Removes every stored blob, sight line and checked mark from the map, as one undoable edit. */
		clear: () =>
			enqueue(async () => {
				const sights = await host.readSightings();
				const rows = markRows(changeRows(await host.readHoldings(), new Map()), await host.readChecked(), null);
				const byId = new Map(rows.map((r) => [r.put.id, r]));
				for (const id of sights.ids) {
					const edit = byId.get(id);
					if (edit) edit.put.extra.terrainSees = null;
					else byId.set(id, { put: { id, extra: { terrainSees: null } } });
				}
				rows.splice(0, rows.length, ...byId.values());
				if (rows.length) await host.write(rows);
				orphans = [];
				await refresh();
				publish({ message: "Removed the terrain data." });
			}),
		close() {
			closed = true;
			abort?.abort();
		},
	};
}

export type Session = ReturnType<typeof createSession>;

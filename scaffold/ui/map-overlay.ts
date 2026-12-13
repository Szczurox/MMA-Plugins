// A plugin's own layers on MMA's main map, shared by the plugins that draw there. Import it from a
// plugin's UI entry: `import { createMapOverlay } from "../../../scaffold/ui/map-overlay";`
//
// MMA gives a plugin only a bare deck.gl surface on the current map. Switching between the vector
// map and the others replaces that map and finalizes every surface on it, so a surface made once is
// silently lost. This follows the map: one surface on whichever map is current, redrawn there.
//
// It uses the app's global `MMA` and imports only types, so it adds nothing to a bundle.

import type { Layer, PickingInfo } from "@deck.gl/core";

/** The main editor map, as `MMA.MapHost` hands it out. */
export type OverlayHost = Parameters<Parameters<typeof MMA.MapHost.each>[0]>[0];

export interface MapOverlayOptions {
	/** The layers to show now. Called again by `redraw`; keep the data it passes on unchanged. */
	layers(host: OverlayHost): Layer[];
	/** Also redraw while the map is zooming, for layers that depend on the zoom. */
	redrawOnZoom?: boolean;
	/** A click on the map. `info.object` is what a `pickable` layer has under the pointer, if any. */
	onClick?: (info: PickingInfo) => void;
	/** Show a pointer over what a `pickable` layer has under the pointer, so it looks clickable. */
	pointerOnObjects?: boolean;
}

export interface MapOverlay {
	/** Puts the layers on the map or takes them off. Call `show(false)` when the plugin is closed. */
	show(visible: boolean): void;
	/** Call after anything `layers` reads has changed. Does nothing while not shown. */
	redraw(): void;
}

export function createMapOverlay({ layers, redrawOnZoom, onClick, pointerOnObjects }: MapOverlayOptions): MapOverlay {
	let stop: (() => void) | null = null;
	let draw: (() => void) | null = null;

	const attach = (host: OverlayHost) => {
		const surface = host.createDeckOverlay();
		const getCursor = ({ isDragging, isHovering }: { isDragging: boolean; isHovering: boolean }) =>
			isHovering ? "pointer" : isDragging ? "grabbing" : "grab";
		const paint = () =>
			surface.setProps({
				layers: layers(host),
				...(onClick && { onClick }),
				...(pointerOnObjects && { getCursor }),
			});
		draw = paint;
		const offZoom = redrawOnZoom ? host.on("zoom", paint) : undefined;
		paint();
		return () => {
			offZoom?.();
			if (draw === paint) draw = null;
			surface.finalize();
		};
	};

	return {
		show(visible) {
			if (visible === (stop !== null)) return;
			if (visible) {
				// Runs now if there is a map, and again on every map that replaces it.
				stop = MMA.MapHost.each(attach);
			} else {
				stop?.();
				stop = null;
			}
		},
		redraw() {
			draw?.();
		},
	};
}

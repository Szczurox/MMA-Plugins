// Where a cloud cover value can come from: the choices of the `cloudSource` field. The sidecar
// answers each row with one of these values (sidecar/src/lookup.rs). To add a source, add it here
// and have the sidecar report it.

export const SOURCES = [
	{ value: "satellite", label: "Satellite" },
	{ value: "era5", label: "ERA5" },
];

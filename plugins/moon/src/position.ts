// Where the Moon appears from a point on the ground. SunCalc's Moon is not used for this: it keeps
// one term each of the orbit and ignores parallax, which put it up to 3 degrees off (six Moon
// widths). This is the lunar theory of Meeus, "Astronomical Algorithms" ch. 47, cut to its larger
// terms, then corrected for parallax (the observer is not at the Earth's centre; up to ~1 degree)
// and refraction. Checked against JPL Horizons.

const RAD = Math.PI / 180;
const sin = (deg: number) => Math.sin(deg * RAD);
const cos = (deg: number) => Math.cos(deg * RAD);
const EARTH_RADIUS_KM = 6378.14;
/** Terrestrial time minus UTC, seconds; within a few seconds of this since 2007. */
const DELTA_T = 69;

/** [D, M, M', F, longitude (1e-6 deg), distance (m)] */
const LONGITUDE = [
	[0, 0, 1, 0, 6288774, -20905355],
	[2, 0, -1, 0, 1274027, -3699111],
	[2, 0, 0, 0, 658314, -2955968],
	[0, 0, 2, 0, 213618, -569925],
	[0, 1, 0, 0, -185116, 48888],
	[0, 0, 0, 2, -114332, -3149],
	[2, 0, -2, 0, 58793, 246158],
	[2, -1, -1, 0, 57066, -152138],
	[2, 0, 1, 0, 53322, -170733],
	[2, -1, 0, 0, 45758, -204586],
	[0, 1, -1, 0, -40923, -129620],
	[1, 0, 0, 0, -34720, 108743],
	[0, 1, 1, 0, -30383, 104755],
	[2, 0, 0, -2, 15327, 10321],
	[0, 0, 1, 2, -12528, 0],
	[0, 0, 1, -2, 10980, 79661],
	[4, 0, -1, 0, 10675, -34782],
	[0, 0, 3, 0, 10034, -23210],
	[4, 0, -2, 0, 8548, -21636],
	[2, 1, -1, 0, -7888, 24208],
	[2, 1, 0, 0, -6766, 30824],
	[1, 0, -1, 0, -5163, -8379],
];

/** [D, M, M', F, latitude (1e-6 deg)] */
const LATITUDE = [
	[0, 0, 0, 1, 5128122],
	[0, 0, 1, 1, 280602],
	[0, 0, 1, -1, 277693],
	[2, 0, 0, -1, 173237],
	[2, 0, -1, 1, 55413],
	[2, 0, -1, -1, 46271],
	[2, 0, 0, 1, 32573],
	[0, 0, 2, 1, 17198],
	[2, 0, 1, -1, 9266],
	[0, 0, 2, -1, 8822],
	[2, -1, 0, -1, 8216],
	[2, 0, -2, -1, 4324],
	[2, 0, 1, 1, 4200],
];

export interface MoonPosition {
	/** Degrees above the horizon as seen from the ground, refraction included. */
	altitude: number;
	/** Degrees clockwise from north. */
	azimuth: number;
}

export function moonPosition(ms: number, lat: number, lng: number): MoonPosition {
	const jd = ms / 86_400_000 + 2440587.5;
	const T = (jd + DELTA_T / 86400 - 2451545) / 36525;

	// Mean longitude, elongation, Sun and Moon anomalies, argument of latitude.
	const L = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;
	const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T;
	const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T;
	const Mm = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T;
	const F = 93.272095 + 483202.0175233 * T - 0.0036539 * T * T;
	// Terms with the Sun's anomaly shrink as the Earth's orbit grows rounder.
	const E = 1 - 0.002516 * T - 0.0000074 * T * T;
	const eccentricity = (m: number) => (m === 0 ? 1 : Math.abs(m) === 1 ? E : E * E);

	const A1 = 119.75 + 131.849 * T;
	const A2 = 53.09 + 479264.29 * T;
	const A3 = 313.45 + 481266.484 * T;
	let sumL = 3958 * sin(A1) + 1962 * sin(L - F) + 318 * sin(A2);
	let sumB =
		-2235 * sin(L) + 382 * sin(A3) + 175 * sin(A1 - F) + 175 * sin(A1 + F) + 127 * sin(L - Mm) - 115 * sin(L + Mm);
	let sumR = 0;
	for (const [d, m, mm, f, l, r] of LONGITUDE) {
		const angle = d * D + m * M + mm * Mm + f * F;
		sumL += l * eccentricity(m) * sin(angle);
		sumR += r * eccentricity(m) * cos(angle);
	}
	for (const [d, m, mm, f, b] of LATITUDE) sumB += b * eccentricity(m) * sin(d * D + m * M + mm * Mm + f * F);

	// Nutation, then ecliptic to equatorial coordinates.
	const node = 125.04 - 1934.136 * T;
	const nutation = -0.00478 * sin(node);
	const tilt = 23.439291 - 0.0130042 * T + 0.00256 * cos(node);
	const lambda = L + sumL / 1e6 + nutation;
	const beta = sumB / 1e6;
	const distance = 385000.56 + sumR / 1000;
	const ra = Math.atan2(sin(lambda) * cos(tilt) - Math.tan(beta * RAD) * sin(tilt), cos(lambda)) / RAD;
	const dec = Math.asin(sin(beta) * cos(tilt) + cos(beta) * sin(tilt) * sin(lambda)) / RAD;

	// Hour angle from apparent sidereal time, which runs on UT.
	const sidereal = 280.46061837 + 360.98564736629 * (jd - 2451545) + nutation * cos(tilt);
	const H = sidereal + lng - ra;

	const centreAltitude = Math.asin(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(H)) / RAD;
	const azimuth = Math.atan2(sin(H), cos(H) * sin(lat) - Math.tan(dec * RAD) * cos(lat)) / RAD + 180;
	// Parallax: from the ground the Moon sits lower than from the Earth's centre.
	const parallax = Math.asin((EARTH_RADIUS_KM / distance) * cos(centreAltitude)) / RAD;
	let altitude = centreAltitude - parallax;
	// Refraction lifts it (Saemundsson's formula); not meaningful well below the horizon.
	if (altitude > -1) altitude += 1.02 / Math.tan((altitude + 10.3 / (altitude + 5.11)) * RAD) / 60;

	return { altitude, azimuth: ((azimuth % 360) + 360) % 360 };
}

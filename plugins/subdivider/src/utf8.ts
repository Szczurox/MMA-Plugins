// The QuickJS guest may have no TextDecoder, and street names are not ASCII.

export function decodeUtf8(bytes: Uint8Array): string {
	if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
	const parts: string[] = [];
	let chunk: number[] = [];
	const flush = () => {
		parts.push(String.fromCharCode(...chunk));
		chunk = [];
	};
	const n = bytes.length;
	for (let i = 0; i < n; ) {
		const b = bytes[i++];
		let cp = b;
		if (b >= 0xf0 && i + 2 < n) {
			cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
		} else if (b >= 0xe0 && b < 0xf0 && i + 1 < n) {
			cp = ((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
		} else if (b >= 0xc0 && b < 0xe0 && i < n) {
			cp = ((b & 31) << 6) | (bytes[i++] & 63);
		}
		if (cp > 0xffff) {
			cp -= 0x10000;
			chunk.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
		} else {
			chunk.push(cp);
		}
		if (chunk.length > 4096) flush();
	}
	flush();
	return parts.join("");
}

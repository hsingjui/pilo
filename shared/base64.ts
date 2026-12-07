const BASE64_ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encodes raw bytes to standard Base64 without relying on DOM globals. */
export function bytesToBase64(bytes: Uint8Array): string {
	const chunks: string[] = [];
	const chunkSize = 0x6000; // multiple of 3 bytes (24 KB)
	for (let offset = 0; offset < bytes.length; offset += chunkSize) {
		const end = Math.min(offset + chunkSize, bytes.length);
		let part = "";
		let i = offset;
		for (; i + 2 < end; i += 3) {
			const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
			part +=
				BASE64_ALPHABET[(n >>> 18) & 63]! +
				BASE64_ALPHABET[(n >>> 12) & 63]! +
				BASE64_ALPHABET[(n >>> 6) & 63]! +
				BASE64_ALPHABET[n & 63]!;
		}
		const remaining = end - i;
		if (remaining === 1) {
			const n = bytes[i]! << 16;
			part +=
				BASE64_ALPHABET[(n >>> 18) & 63]! +
				BASE64_ALPHABET[(n >>> 12) & 63]! +
				"==";
		} else if (remaining === 2) {
			const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
			part +=
				BASE64_ALPHABET[(n >>> 18) & 63]! +
				BASE64_ALPHABET[(n >>> 12) & 63]! +
				BASE64_ALPHABET[(n >>> 6) & 63]! +
				"=";
		}
		chunks.push(part);
	}
	return chunks.join("");
}

const BASE64_DECODE = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
	BASE64_DECODE[BASE64_ALPHABET.charCodeAt(i)] = i;
}

/** Decodes standard Base64 to raw bytes without relying on DOM globals. */
export function base64ToBytes(data: string): Uint8Array {
	// Match atob: only ASCII whitespace is ignored, and padding is optional.
	let cleaned = data.replace(/[ \t\n\f\r]/g, "");
	if (cleaned.length % 4 === 0) cleaned = cleaned.replace(/={1,2}$/, "");
	if (cleaned.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(cleaned)) {
		throw new SyntaxError("Invalid Base64 data");
	}
	const length = Math.floor((cleaned.length * 3) / 4);
	const bytes = new Uint8Array(length);
	let out = 0;
	for (let i = 0; i < cleaned.length; i += 4) {
		const a = BASE64_DECODE[cleaned.charCodeAt(i)] ?? 0;
		const b = BASE64_DECODE[cleaned.charCodeAt(i + 1)] ?? 0;
		const c = BASE64_DECODE[cleaned.charCodeAt(i + 2)] ?? 0;
		const d = BASE64_DECODE[cleaned.charCodeAt(i + 3)] ?? 0;
		const n = (a << 18) | (b << 12) | (c << 6) | d;
		if (out < length) bytes[out++] = (n >>> 16) & 255;
		if (out < length) bytes[out++] = (n >>> 8) & 255;
		if (out < length) bytes[out++] = n & 255;
	}
	return bytes;
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	strip_verbatim,
	windows_compare_key,
} from "../../shared/windows-path.ts";

test("Windows path helpers match the shared Rust and TypeScript cases", () => {
	const fixture = readFileSync(
		new URL("../fixtures/windows-path-cases.tsv", import.meta.url),
		"utf8",
	);
	for (const line of fixture.trimEnd().split(/\r?\n/)) {
		const [input, stripped, key] = line.split("\t");
		assert.equal(strip_verbatim(input), stripped, input);
		assert.equal(windows_compare_key(input), key, input);
	}
});

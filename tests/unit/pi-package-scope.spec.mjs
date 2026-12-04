import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("tracked source does not reference the legacy Pi package scope", () => {
	const result = spawnSync(
		"git",
		[
			"grep",
			"-nIF",
			"@mariozechner",
			"--",
			".",
			":(exclude)tests/unit/pi-package-scope.spec.mjs",
		],
		{ cwd: new URL("../../", import.meta.url), encoding: "utf8" },
	);

	assert.ifError(result.error);
	assert.equal(result.status, 1, result.stderr || result.stdout);
});

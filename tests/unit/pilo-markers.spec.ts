import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PILO_MARKERS as EXTENSION_PILO_MARKERS } from "../../crates/pilo-server/extensions/markers.js";
import registerModelCatalogExtension from "../../crates/pilo-server/extensions/model-catalog.js";
import {
	LEGACY_PILO_MARKERS,
	matchesMarker,
	parseMarker,
	PILO_MARKERS,
} from "../../shared/pilo-markers.ts";
import {
	isPiModelCatalogErrorTitle,
	isPiModelCatalogTitle,
	PI_MODEL_CATALOG_ERROR_TITLE,
	PI_MODEL_CATALOG_TITLE,
} from "../../shared/pi-model-catalog-extension.ts";

interface MarkerFixture {
	markers: Record<string, string>;
	legacy: Record<string, string>;
	parseCases: {
		input: string;
		expected: { channel: string; version: number } | null;
	}[];
}

const fixture: MarkerFixture = JSON.parse(
	readFileSync(
		new URL("../fixtures/pilo-markers.json", import.meta.url),
		"utf8",
	),
);

test("TypeScript and extension marker tables match the shared fixture", () => {
	assert.deepEqual(PILO_MARKERS, fixture.markers);
	assert.deepEqual(EXTENSION_PILO_MARKERS, fixture.markers);
	assert.deepEqual(LEGACY_PILO_MARKERS, fixture.legacy);
	assert.equal(PI_MODEL_CATALOG_TITLE, PILO_MARKERS.MODEL_CATALOG);
	assert.equal(PI_MODEL_CATALOG_ERROR_TITLE, PILO_MARKERS.MODEL_CATALOG_ERROR);
});

test("parseMarker matches every shared fixture case", () => {
	for (const { input, expected } of fixture.parseCases) {
		assert.deepEqual(parseMarker(input), expected, `input=${input}`);
	}
});

test("matchesMarker and model-catalog helpers accept canonical and legacy markers", () => {
	assert.equal(
		matchesMarker(PILO_MARKERS.MODEL_CATALOG, PILO_MARKERS.MODEL_CATALOG),
		true,
	);
	assert.equal(
		matchesMarker(
			LEGACY_PILO_MARKERS.MODEL_CATALOG,
			PILO_MARKERS.MODEL_CATALOG,
		),
		true,
	);
	assert.equal(
		matchesMarker(
			LEGACY_PILO_MARKERS.MODEL_CATALOG_ERROR,
			PILO_MARKERS.MODEL_CATALOG_ERROR,
		),
		true,
	);
	assert.equal(
		matchesMarker(
			LEGACY_PILO_MARKERS.MODEL_CATALOG,
			PILO_MARKERS.MODEL_CATALOG_ERROR,
		),
		false,
	);
	assert.equal(matchesMarker(null, PILO_MARKERS.MODEL_CATALOG), false);
	assert.equal(matchesMarker(undefined, PILO_MARKERS.MODEL_CATALOG), false);

	assert.equal(isPiModelCatalogTitle(PILO_MARKERS.MODEL_CATALOG), true);
	assert.equal(isPiModelCatalogTitle(LEGACY_PILO_MARKERS.MODEL_CATALOG), true);
	assert.equal(isPiModelCatalogTitle(PILO_MARKERS.MODEL_CATALOG_ERROR), false);

	assert.equal(
		isPiModelCatalogErrorTitle(PILO_MARKERS.MODEL_CATALOG_ERROR),
		true,
	);
	assert.equal(
		isPiModelCatalogErrorTitle(LEGACY_PILO_MARKERS.MODEL_CATALOG_ERROR),
		true,
	);
	assert.equal(isPiModelCatalogErrorTitle(PILO_MARKERS.MODEL_CATALOG), false);
});

test("model-catalog extension imports markers.js and emits canonical markers", async () => {
	let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
	registerModelCatalogExtension({
		registerCommand: (
			name: string,
			spec: { handler: (args: string, ctx: unknown) => Promise<void> },
		) => {
			if (name === "pilo_model_catalog") handler = spec.handler;
		},
		setModel: async () => undefined,
		setThinkingLevel: () => undefined,
		getThinkingLevel: () => "medium",
	});
	assert.ok(handler);

	const confirmed: { title: string; message: string }[] = [];
	await handler("", {
		modelRegistry: { getAvailable: () => [] },
		model: null,
		thinkingLevel: "off",
		scopedModels: [],
		ui: {
			confirm: async (title: string, message: string) => {
				confirmed.push({ title, message });
			},
		},
	});
	assert.equal(confirmed[0]?.title, PILO_MARKERS.MODEL_CATALOG);

	await handler("", {
		modelRegistry: {
			getAvailable: () => {
				throw new Error("boom");
			},
		},
		ui: {
			confirm: async (title: string, message: string) => {
				confirmed.push({ title, message });
			},
		},
	});
	assert.equal(confirmed[1]?.title, PILO_MARKERS.MODEL_CATALOG_ERROR);
	assert.equal(confirmed[1]?.message, "boom");
});

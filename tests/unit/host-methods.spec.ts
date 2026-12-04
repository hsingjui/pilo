import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import {
	HOST_API_METHOD_META,
	HOST_API_PROTOCOL_VERSION,
	type HostApiMethodSpec,
} from "@shared/api/host-methods";

type GeneratedMethodTable = {
	protocolVersion: string;
	methods: (HostApiMethodSpec & { params: { name: string }[] })[];
};

function readGeneratedMethodTable(): GeneratedMethodTable {
	const raw = readFileSync(
		new URL("../../shared/api/host-methods.json", import.meta.url),
		"utf8",
	);
	return JSON.parse(raw) as GeneratedMethodTable;
}

/** Reads each method's `params` property names from the `HostApiMethods` type. */
function typeScriptParamNames(): Map<string, string[]> {
	const sharedDir = fileURLToPath(new URL("../../shared/", import.meta.url));
	const config = ts.getParsedCommandLineOfConfigFile(
		`${sharedDir}tsconfig.json`,
		{},
		{ ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
	);
	assert.ok(config, "failed to read shared/tsconfig.json");
	const file = `${sharedDir}api/host-methods.ts`;
	const program = ts.createProgram({
		rootNames: [file],
		options: config.options,
	});
	const checker = program.getTypeChecker();
	const declaration = program
		.getSourceFile(file)
		?.statements.find(
			(statement): statement is ts.TypeAliasDeclaration =>
				ts.isTypeAliasDeclaration(statement) &&
				statement.name.text === "HostApiMethods",
		);
	assert.ok(declaration, "HostApiMethods type not found");
	const methods = checker.getTypeAtLocation(declaration.name);
	return new Map(
		checker.getPropertiesOfType(methods).map((method) => {
			const params = checker.getPropertyOfType(
				checker.getTypeOfSymbol(method),
				"params",
			);
			assert.ok(params, `missing params type for ${method.name}`);
			const names = checker
				.getPropertiesOfType(checker.getTypeOfSymbol(params))
				.map((param) => param.name);
			return [method.name, names.toSorted()];
		}),
	);
}

describe("Host API method table parity", () => {
	it("matches Rust-generated host-methods.json in names, scopes, kinds, and protocol version", () => {
		const generated = readGeneratedMethodTable();

		assert.equal(generated.protocolVersion, HOST_API_PROTOCOL_VERSION);

		const generatedByName = new Map(
			generated.methods.map((spec) => [spec.name, spec]),
		);
		assert.equal(
			generatedByName.size,
			generated.methods.length,
			"generated method names must be unique",
		);

		const tsNames = Object.keys(HOST_API_METHOD_META).toSorted();
		const rustNames = [...generatedByName.keys()].toSorted();
		assert.deepEqual(tsNames, rustNames);

		for (const [name, tsMeta] of Object.entries(HOST_API_METHOD_META)) {
			const rustSpec = generatedByName.get(name);
			assert.ok(rustSpec, `missing Rust spec for ${name}`);
			assert.equal(
				tsMeta.scope,
				rustSpec.scope,
				`scope mismatch for method ${name}`,
			);
			assert.equal(
				tsMeta.kind,
				rustSpec.kind,
				`kind mismatch for method ${name}`,
			);
		}
	});

	it("matches Rust-generated host-methods.json in parameter names", () => {
		const tsParams = typeScriptParamNames();
		for (const method of readGeneratedMethodTable().methods) {
			assert.deepEqual(
				tsParams.get(method.name),
				method.params.map((param) => param.name).toSorted(),
				`parameter mismatch for method ${method.name}`,
			);
		}
	});
});

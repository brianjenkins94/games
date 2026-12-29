import type { InlineConfig } from "vite";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import { defaults } from "@brianjenkins94/util/vite/defaults";
import { inlineTests } from "@brianjenkins94/util/vite/plugins/inlineTests";
import { build, mergeConfig } from "vite";
import manifest from "./package.json" with { "type": "json" };

export const OUT = path.join(import.meta.dirname, "../../docs/cards");

export async function buildExtension(more: InlineConfig = {}) {
	return build(mergeConfig(mergeConfig(defaults, {
		"configFile": false,
		"root": import.meta.dirname,
		// (TypeScript takes the editor for Node unless this says otherwise)
		"define": { "process.browser": "true" },
		"plugins": [
			inlineTests(),
			{
				"name": "manifest",
				// The bundle is CommonJS, as a web extension's is, and the editor won't start one whose manifest says it's a module.
				"generateBundle": function() {
					this.emitFile({
						"type": "asset",
						"fileName": "package.json",
						"source": JSON.stringify({ ...manifest, "type": undefined }, undefined, 2)
					});
				}
			}
		],
		"build": {
			"lib": {
				"entry": "extension.ts",
				"formats": ["cjs"],
				"fileName": () => "extension.js"
			},
			"outDir": OUT,
			// (what only an inline test imports goes with it)
			"rolldownOptions": {
				"external": ["vscode"],
				"treeshake": { "moduleSideEffects": false }
			}
		}
	}), more));
}

if (isEntry(import.meta)) {
	await buildExtension();
}

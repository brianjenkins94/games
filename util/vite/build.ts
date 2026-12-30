import * as path from "node:path";
import { buildApp } from "@brianjenkins94/util/vite/build";
import { polyfillNode } from "@brianjenkins94/util/vite/plugins/polyfillNode";

await buildApp(process.cwd(), path.resolve(import.meta.dirname, "../.."), {
	"baseDir": "games",
	"overrides": {
		"plugins": [
			polyfillNode(["path", "url"])
		],
		// (a worker is bundled by itself)
		"worker": {
			"plugins": () => [
				polyfillNode(["path", "url"])
			]
		}
	}
});

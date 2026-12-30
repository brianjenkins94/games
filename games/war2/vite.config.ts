import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { defineConfig } from "vite";

// Warcraft 2's own pictures and maps, by the same paths as what stands in for them in assets/.
const ASSETS = "https://brianjenkins94.github.io/assets/war2/";
// (scripts/assets.sh)
const HERE = path.join(import.meta.dirname, "assets/original");

export default defineConfig({
	"experimental": {
		"renderBuiltUrl": (filename) => (filename.startsWith("assets/") && !filename.endsWith(".js")
			? ASSETS + filename.replace("assets/", "")
			: undefined)
	},
	"plugins": [
		{
			"name": "originals",
			"configureServer": function({ middlewares }) {
				middlewares.use(function(request, _, next) {
					const asked = request.url.replace("/assets/", "/");

					if (asked !== request.url && fs.existsSync(path.join(HERE, decodeURI(asked)))) {
						request.url = `/assets/original${asked}`;
					}

					next();
				});
			},
			// (files that are the same are built as one, which has one address)
			"generateBundle": function(_, bundle) {
				for (const file of Object.values(bundle)) {
					if (file.type === "asset" && file.fileName.startsWith("assets/") && file.originalFileNames.length > 1) {
						this.error(`${file.originalFileNames.join(" and ")} are the same, so one of Warcraft 2's would be used for both.`);
					}
				}
			}
		}
	]
});

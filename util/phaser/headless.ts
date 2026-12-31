import type { GameModule } from "./scene";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";

// Imported before a game's tests, so Phaser loads in Node, where it plays without drawing.
const nothing = () => undefined;

const pen = new Proxy({}, {
	"get": function(_, property) {
		if (property === "getImageData") {
			return () => ({
				"data": [0, 0, 0, 0]
			});
		}

		// (what's written takes no room)
		if (property === "measureText") {
			return () => ({
				"actualBoundingBoxAscent": 0,
				"actualBoundingBoxDescent": 0,
				"width": 0
			});
		}

		return nothing;
	},
	"set": () => true
});

function element() {
	return {
		"addEventListener": nothing,
		"appendChild": nothing,
		"canPlayType": () => "",
		"getBoundingClientRect": () => ({
			"left": 0,
			"top": 0,
			"width": 1,
			"height": 1
		}),
		"getContext": () => pen,
		"height": 1,
		"removeEventListener": nothing,
		"setAttribute": nothing,
		"style": {},
		"width": 1
	};
}

class LoadedImage {
	height = 64;
	onload = nothing;
	width = 64;

	get src() {
		return "";
	}

	// (a sheet is cut up by how big it is, which a PNG says at its start)
	set src(address: string) {
		if (address.endsWith(".png")) {
			const start = fs.readFileSync(url.fileURLToPath(address), { "encoding": null });

			this.width = start.readUInt32BE(16);
			this.height = start.readUInt32BE(20);
		}

		setTimeout(() => {
			this.onload();
		});
	}
}

Object.assign(globalThis, {
	"addEventListener": nothing,
	"cancelAnimationFrame": nothing,
	"document": {
		"addEventListener": nothing,
		"body": element(),
		"createElement": element,
		"documentElement": element(),
		"readyState": "complete",
		"removeEventListener": nothing
	},
	"focus": nothing,
	"HTMLCanvasElement": class {},
	"HTMLElement": class {},
	"HTMLVideoElement": class {},
	"Image": LoadedImage,
	"removeEventListener": nothing,
	"requestAnimationFrame": nothing,
	"screen": { "height": 1, "width": 1 },
	"window": globalThis
});

// A game's scene, once it's made. (Phaser is imported here, as it looks for a browser as it loads)
export async function play(module: GameModule): Promise<{ "game": any; "scene": any }> {
	const { "default": Phaser } = await import("phaser");
	const { createScene } = await import("./scene");

	// (a picture is sent to a graphics card as it changes, and there is none)
	Phaser.Textures.TextureSource.prototype.update = nothing;

	return new Promise(function(resolve) {
		const game = new Phaser.Game({
			"type": Phaser.HEADLESS,
			"audio": { "noAudio": true },
			"banner": false,
			"loader": { "imageLoadType": "HTMLImageElement" },
			"physics": { "default": "arcade" },
			"scene": createScene({
				...module,
				"create": function(scene) {
					module.create?.(scene);
					resolve({ "game": game, "scene": scene });
				}
			})
		});

		setTimeout(function step() {
			if (!game.scene.isActive(module.name)) {
				game.headlessStep(0, 16);
				setTimeout(step);
			}
		});
	});
}

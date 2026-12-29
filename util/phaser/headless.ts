// Imported before a game's tests, so Phaser loads in Node, where it plays without drawing.
const nothing = () => undefined;

const pen = new Proxy({}, {
	"get": function(_, property) {
		if (property === "getImageData") {
			return () => ({ "data": [0, 0, 0, 0] });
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
		"getBoundingClientRect": () => ({ "left": 0, "top": 0, "width": 1, "height": 1 }),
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

	set src(_: string) {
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

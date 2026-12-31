import Phaser from "phaser";
import { createScene } from "../../util/phaser/scene";
import { create, name, preload, update } from "./game";

// eslint-disable-next-line no-new -- a Phaser game starts as it's made
new Phaser.Game({
	"type": Phaser.AUTO,
	"parent": "game-container",
	"physics": { "default": "arcade" },
	"pixelArt": true,
	// (the pictures come from the assets' own site)
	"loader": { "crossOrigin": "anonymous" },
	"scale": { "mode": Phaser.Scale.RESIZE },
	"scene": createScene({
		"name": name,
		"preload": preload,
		"create": create,
		"update": update
	})
});

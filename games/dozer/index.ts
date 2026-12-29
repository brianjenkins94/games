import Phaser from "phaser";
import { createScene } from "../../util/phaser/scene";
import * as game from "./game";

// eslint-disable-next-line no-new -- a Phaser game starts as it's made
new Phaser.Game({
	"type": Phaser.AUTO,
	"parent": "game-container",
	"physics": { "default": "arcade" },
	"scale": {
		"mode": Phaser.Scale.FIT,
		"autoCenter": Phaser.Scale.CENTER_BOTH
	},
	"scene": createScene(game)
});

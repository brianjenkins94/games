import Phaser from "phaser";
import { thingsThatAre } from "./things";

declare module "phaser" {
	interface Scene {
		"query": (kind: string) => any[];
	}
}

export interface GameModule {
	"name": string;
	"init"?: (scene: Phaser.Scene, ...args: any[]) => void;
	"preload"?: (scene: Phaser.Scene, ...args: any[]) => void;
	// Once, on the first `preupdate` after `preload`.
	"preupdate"?: (scene: Phaser.Scene) => void;
	"create"?: (scene: Phaser.Scene, ...args: any[]) => void;
	"update"?: (scene: Phaser.Scene, time: number, delta: number) => void;
}

export function createScene(game: GameModule): () => Phaser.Scene {
	return function() {
		const scene = new Phaser.Scene(game.name);

		return Object.assign(scene, {
			"query": (kind: string) => thingsThatAre(scene, kind),
			"init": function(...args: any[]) {
				game.init?.(scene, ...args);
			},
			"preload": function(...args: any[]) {
				game.preload?.(scene, ...args);

				if (game.preupdate !== undefined) {
					scene.events.once("preupdate", function() {
						game.preupdate(scene);
					});
				}
			},
			"create": function(...args: any[]) {
				game.create?.(scene, ...args);
			},
			"update": function(time: number, delta: number) {
				game.update?.(scene, time, delta);
			}
		});
	};
}

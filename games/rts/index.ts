import type { Match } from "../../util/match";
import Phaser from "phaser";
import { joinMatch } from "../../util/match";
import { createScene } from "../../util/phaser/scene";
import * as game from "./game";

const PUBLISHED = "https://brianjenkins94.github.io/games/rts/";

const status = document.querySelector<HTMLElement>("#status");
const invitation = document.querySelector<HTMLInputElement>("#invitation");

function showStatus({ code, full, team }: Match) {
	status.textContent = team === undefined
		? full
			? "Watching: both teams are taken"
			: "Joining…"
		: `You're ${team}${full
			? ""
			: ", and nobody else is here yet"}`;

	invitation.hidden = code === undefined;

	if (code !== undefined) {
		invitation.value = `${PUBLISHED}?match=${code}`;
	}
}

// eslint-disable-next-line no-new -- a Phaser game starts as it's made
new Phaser.Game({
	"type": Phaser.AUTO,
	"parent": "game-container",
	"physics": { "default": "arcade" },
	"scale": {
		"mode": Phaser.Scale.FIT,
		"autoCenter": Phaser.Scale.CENTER_BOTH
	},
	"scene": createScene({
		...game,
		"create": function(scene) {
			game.create(scene);

			const match = joinMatch(scene, game.name, game.teams);

			setInterval(showStatus, 250, match);
			document.querySelector("#invite").addEventListener("click", function() {
				match.invite();
				showStatus(match);
				invitation.select();
			});
		}
	})
});

import type { Match } from "../../util/match";
import Phaser from "phaser";
import { joinMatch } from "../../util/match";
import { createScene } from "../../util/phaser/scene";
import { control, showControls } from "./controls";
import * as game from "./game";
import { isDrawn } from "./levels";
import { showMinimap } from "./minimap";
import { showPanel } from "./panel";

const PUBLISHED = "https://brianjenkins94.github.io/games/war2/";

const status = document.querySelector<HTMLElement>("#status");
const ending = document.querySelector<HTMLElement>("#ending");
const invitation = document.querySelector<HTMLInputElement>("#invitation");

function showStatus(match: Match) {
	const { code, fault, full, gone, hosting, lost, team, waitingFor } = match;
	const hasLost = lost.includes(team);
	// (the match goes on, for whoever's left to look around)
	const isOver = hasLost || (team !== undefined && lost.length === game.teams.length - 1);

	showControls(match, hosting);
	status.textContent = team === undefined
		? full
			? "Both teams are taken"
			: "Joining…"
		: `You're ${team}${full
			? ""
			: ", and nobody else is here yet"}`;

	ending.textContent = !isOver
		? ""
		: hasLost
			? "Defeat"
			: "Victory";

	if (isOver) {
		status.textContent = `You're ${team}, and you've ${hasLost
			? "lost"
			: "won"}`;
	} else if (waitingFor !== undefined) {
		status.textContent = `Waiting for ${waitingFor}`;
	} else if (gone.length > 0) {
		status.textContent = `You're ${team}, and ${gone.join(" and ")} left`;
	}

	if (fault !== undefined) {
		status.textContent = `The match goes on, but ${fault}`;
	}

	invitation.hidden = code === undefined;

	if (code !== undefined) {
		invitation.value = `${PUBLISHED}?match=${code}${isDrawn
			? "&map=field"
			: ""}`;
	}
}

// eslint-disable-next-line no-new -- a Phaser game starts as it's made
new Phaser.Game({
	"type": Phaser.AUTO,
	"parent": "game-container",
	"physics": { "default": "arcade" },
	// (or a frame is counted as a 60th of a second at most while another window has the focus, however long it took)
	"fps": { "smoothStep": false },
	// (a pixel is one of the screen's, so a bigger window shows more of the field)
	"pixelArt": true,
	"scale": { "mode": Phaser.Scale.RESIZE },
	"scene": createScene({
		...game,
		"create": function(scene) {
			game.create(scene);

			const match = joinMatch(scene, game);

			control(match);
			setInterval(showStatus, 250, match);
			document.querySelector("#panel").addEventListener("contextmenu", (event) => { event.preventDefault(); });
			scene.events.on("postupdate", () => { showPanel(scene); });
			showMinimap(scene, game.teams);
			document.querySelector("#invite").addEventListener("click", function() {
				match.invite();
				showStatus(match);
				invitation.select();
			});
		}
	})
});

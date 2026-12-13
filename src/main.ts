import "./index.css";
import { startMove } from "./services/move.js";

// On speeedy.pages.dev the Move decides first (ADR 0006): the app loads only where it stays.
void startMove()
	.catch(() => true)
	.then((stay) => {
		if (stay) void import("./components/app-shell.js");
	});

import "./index.css";
import "./components/app-shell.js";
import { classicTelemetry } from "./banner/classic-telemetry.js";

// One count per page load: Classic is the one route, `/classic`, whatever its hash route does.
classicTelemetry().trackPageview();

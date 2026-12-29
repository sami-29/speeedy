// The model test, run by hand (ticket 115). See run.ts for what it does and its options.
import { main } from "./run.ts";

process.exitCode = await main(process.argv.slice(2), process.env, {
	fetch,
	log: (line) => console.log(line),
});

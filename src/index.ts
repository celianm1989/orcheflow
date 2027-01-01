import { main } from "./cli.js";

const args = process.argv.slice(2);
// « npm start -- "Votre tâche" » garde son comportement : seul un premier argument « --team » ouvre le mode Équipe.
process.exitCode = args[0] === "--team" ? await (await import("./team-cli.js")).teamMain(args.slice(1)) : await main(args);

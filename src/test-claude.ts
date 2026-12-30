import { callClaude } from "./connectors/claude.js";

console.log("Envoi du prompt à Claude...");

const response = await callClaude(
  "Réponds uniquement par : ORCHEFLOW_CLAUDE_OK"
);

console.log(response);
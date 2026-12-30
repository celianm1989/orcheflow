import { callCodex } from "./connectors/codex.js";

console.log("Envoi du prompt à Codex...");

const response = await callCodex(
  "Réponds uniquement par : ORCHEFLOW_CODEX_OK"
);

console.log(response);
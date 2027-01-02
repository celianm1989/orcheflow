import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { defaultTeams } from "../default-teams.js";
import type { Provider } from "../errors.js";
import { createUiServer } from "./server.js";

const role = (name: string) => ({ name, description: "", instructions: `Profil ${name}` });
const agents = [
  { id: "a1", name: "Arthur", description: "", provider: "Codex", model: "gpt-a", instructions: "", role: role("Product Owner") },
  { id: "a2", name: "Alice", description: "", provider: "Claude", model: "opus", instructions: "Utilise React.", role: role("Développeur") },
  { id: "a3", name: "Bob", description: "", provider: "Claude", model: "sonnet", instructions: "", role: role("Développeur") },
];
const body = { projectId: "1", message: "Fais le travail", history: [], mode: "team", allowCodexWrite: false, agents, maxCalls: 6, maxCycles: 1 };
const all = { write: true, commands: true, install: true };
type Call = { provider: string; model?: string; access: string; prompt: string; signal?: AbortSignal };

async function start(t: TestContext, reply: (call: Call) => unknown, available?: readonly Provider[]) {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-team-ui-"));
  const calls: Call[] = [];
  const server = createUiServer([{ id: "1", name: "Projet", root }], (_project, _codex, _claude, _activity, _debug, models) => {
    const link = (provider: "Codex" | "Claude") => async (prompt: string, signal?: AbortSignal, access = "read-only") => {
      const call = { provider, model: models[provider], access, prompt, signal };
      calls.push(call);
      return JSON.stringify(await reply(call));
    };
    return { Codex: link("Codex"), Claude: link("Claude") };
  }, false, undefined, [], undefined, available);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, data: object, signal?: AbortSignal) => fetch(`${origin}${path}`, {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(data), signal });
  return { calls, origin, post, root };
}
const records = (text: string) => text.trim().split("\n").map((line) => JSON.parse(line));
const isAnalysis = ({ prompt }: Call) => prompt.includes("Étape : analyse de la demande.");
const plan = (missions: [string, string, string?][]) => ({
  items: missions.map(([id]) => ({ id: `E${id}`, type: "feature", text: `Exigence ${id}` })),
  missions: missions.map(([id, agentId, kind = "analysis"]) => ({ id, agentId, title: `Titre ${id}`, mission: "Texte", kind, items: [`E${id}`] })),
});
const done = ({ prompt }: Call) => {
  const context = JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!);
  return { status: "done", summary: "Fait", result: `Résultat de ${context.agentName}`, items: (context.items ?? []).map(({ id }: { id: string }) => ({ id, status: "met", evidence: "Preuve" })) };
};

test("UI équipe : chaque agent garde son modèle et ses consignes, le détail est diffusé", async (t) => {
  const { calls, origin, post } = await start(t, (call) => isAnalysis(call) ? plan([["M1", "a2"], ["M2", "a3"]]) : done(call));
  assert.equal((await (await fetch(`${origin}/api/projects`)).json() as { supportsTeams: boolean }).supportsTeams, true);
  const response = await post("/api/run", body);
  assert.equal(response.status, 200);
  const lines = records(await response.text());
  const missions = calls.filter(({ prompt }) => prompt.includes("Texte") && !prompt.includes("Étape : réponse finale."));
  assert.deepEqual(missions.map(({ provider, model }) => [provider, model]), [["Claude", "opus"], ["Claude", "sonnet"]]);
  assert.ok(calls.every(({ access }) => access === "read-only"));
  assert.deepEqual(lines.filter(({ type }) => type === "agent.call").map(({ agent }) => agent.name).sort(), ["Alice", "Arthur", "Bob"]);
  assert.deepEqual(lines.find(({ type, agent }) => type === "agent.call" && agent.id === "a2").agent, { id: "a2", name: "Alice", instructions: "Utilise React." });
  assert.ok(lines.some(({ type, text }) => type === "progress" && /Alice — Développeur : /.test(text)), JSON.stringify(lines.filter(({ type }) => type === "progress")));
  assert.deepEqual(lines.at(-1).result.items.map(({ status }: { status: string }) => status), ["met", "met"]);
  assert.equal(lines.at(-1).result.status, "succeeded");
});

test("UI équipes : deux équipes collaborent, chacune avec sa mission ; seuls les agents utiles sont appelés", async (t) => {
  const teams = [{ id: "t1", name: "Software Engineering", mission: "Livrer un logiciel", instructions: "Consigne logicielle" }, { id: "t2", name: "Product Design", mission: "Concevoir l’expérience", instructions: "Consigne design" }];
  const members = [{ ...agents[0], teamId: "t1" }, { ...agents[1], teamId: "t1" }, { ...agents[2], teamId: "t2" }, { ...agents[2], id: "a4", name: "Dina", model: "haiku", teamId: "t2" }];
  const { calls, origin, post } = await start(t, (call) => isAnalysis(call) ? plan([["M1", "a2"], ["M2", "a3"]]) : done(call));
  assert.equal((await (await fetch(`${origin}/api/projects`)).json() as { defaultTeams: unknown[] }).defaultTeams.length, 35);
  const lines = records(await (await post("/api/run", { ...body, agents: members, teams })).text());
  const context = ({ prompt }: Call) => JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!);
  const analysis = context(calls.find(isAnalysis)!);
  assert.deepEqual(analysis.teams.map(({ name }: { name: string }) => name), ["Software Engineering", "Product Design"]);
  assert.deepEqual(analysis.team.map(({ name, team }: { name: string; team: string }) => [name, team]), [["Arthur", "Software Engineering"], ["Alice", "Software Engineering"], ["Bob", "Product Design"], ["Dina", "Product Design"]]);
  // Chaque agent reçoit les instructions de sa seule équipe, et Dina, inutile ici, n'est pas appelée.
  const mission = (model: string) => calls.find((call) => call.model === model && !isAnalysis(call))!;
  assert.deepEqual(context(mission("opus")).agentTeam, { name: "Software Engineering", mission: "Livrer un logiciel", instructions: "Consigne logicielle" });
  assert.equal(context(mission("sonnet")).agentTeam.instructions, "Consigne design");
  assert.ok(calls.every(({ model, access }) => model !== "haiku" && access === "read-only"));
  assert.ok(lines.some(({ type, text }) => type === "progress" && text.includes("Alice — Software Engineering — Développeur : ")));
  assert.equal(lines.find(({ type, agent }) => type === "agent.call" && agent.id === "a3").agent.team, "Product Design");
  // La session enregistrée garde les équipes et leurs agents.
  const { id } = lines.find(({ type }) => type === "session");
  const session = await (await fetch(`${origin}/api/session?id=${id}`)).json() as { teams: { name: string; agents: { name: string }[] }[] };
  assert.deepEqual(session.teams.map((team) => [team.name, team.agents.map(({ name }) => name)]), [["Software Engineering", ["Arthur", "Alice"]], ["Product Design", ["Bob", "Dina"]]]);
});

test("UI équipes : une équipe invalide ou absente est refusée, plus de 20 agents sont acceptés", async (t) => {
  const { calls, post } = await start(t, (call) => isAnalysis(call) ? plan([["M1", "b7"]]) : done(call));
  const team = { id: "t1", name: "Équipe", mission: "", instructions: "" };
  for (const change of [{ agents: [{ ...agents[0], teamId: "absente" }] }, { agents: [{ ...agents[0], teamId: "absente" }], teams: [team] }, { teams: [team, team] }, { teams: [{ ...team, name: "" }] }, { teams: {} }])
    assert.equal((await post("/api/run", { ...body, ...change })).status, 400, JSON.stringify(change));
  assert.equal(calls.length, 0);
  const many = Array.from({ length: 30 }, (_, index) => ({ ...agents[1], id: `b${index}`, name: `Agent ${index}`, teamId: "t1" }));
  assert.equal((await post("/api/run", { ...body, agents: many, teams: [team] })).status, 200);
});

test("UI équipe : une demande adressée à un agent ne sollicite que cet agent", async (t) => {
  const { calls, post } = await start(t, (call) => isAnalysis(call) ? plan([["M1", "a3"]]) : done(call));
  await (await post("/api/run", { ...body, targetAgentId: "a3" })).text();
  assert.ok(calls.length > 0);
  assert.ok(calls.every(({ model }) => model === "sonnet"));
});

test("UI équipe : chaque agent de Tech Team appelle son propre fournisseur, sauf si le serveur n'en a qu'un", async (t) => {
  const team = defaultTeams.find(({ id }) => id === "tech-team")!;
  const members = team.agents.map(({ name, provider }, index) => ({ id: `m${index}`, name, description: "", provider, model: "", instructions: "", role: role(name) }));
  assert.deepEqual([...new Set(members.map(({ provider }) => provider))].sort(), ["Claude", "Codex"]);
  const answer = { items: [{ id: "E1", type: "objective", text: "Répondre" }], answer: "Réponse", itemReports: [{ id: "E1", status: "met", evidence: "Preuve" }], missions: [] };
  for (const available of [["Codex", "Claude"], ["Claude"], ["Codex"]] as const) {
    const { calls, origin, post } = await start(t, () => answer, available);
    assert.deepEqual((await (await fetch(`${origin}/api/projects`)).json() as { availableProviders: string[] }).availableProviders, available);
    for (const member of members) {
      calls.length = 0;
      await (await post("/api/run", { ...body, agents: members, targetAgentId: member.id })).text();
      const expected = available.length === 2 ? member.provider : available[0];
      assert.ok(calls.length > 0 && calls.every(({ provider }) => provider === expected), `${member.name} : ${expected} attendu`);
    }
  }
});

test("UI équipe : une configuration invalide est refusée avant tout appel", async (t) => {
  const { calls, post } = await start(t, done);
  for (const change of [
    { agents: [] }, { agents: undefined }, { agents: [{ ...agents[0], provider: "Autre" }] }, { agents: [agents[0], agents[0]] }, { agents: [{ ...agents[0], model: "--flag" }] },
    { agents: [{ ...agents[0], role: undefined }] }, { targetAgentId: "absent" }, { maxCalls: 31 }, { maxCycles: 31 },
    { allowCodexWrite: true }, { allowProductWrite: true }, { permissions: { write: "oui" } }, { permissions: null }, { resume: {} },
  ]) assert.equal((await post("/api/run", { ...body, ...change })).status, 400, JSON.stringify(change));
  assert.equal(calls.length, 0);
});

test("UI équipe : l'écriture exige l'autorisation et reste limitée aux missions de réalisation", async (t) => {
  let folder = "";
  const reply = (call: Call) => {
    if (call.access === "workspace-write") writeFileSync(join(folder, "app.js"), "1");
    return isAnalysis(call) ? plan([["M1", "a2", "write"], ["M2", "a3", "review"]]) : done(call);
  };
  for (const write of [false, true]) {
    const { calls, post, root } = await start(t, reply);
    folder = root;
    const reader = (await post("/api/run", { ...body, permissions: { write, commands: write, install: write } })).body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    let answered = false;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      text += chunk.value;
      const line = text.split("\n").slice(0, -1).find((entry) => entry.includes('"type":"question"'));
      if (!line || answered) continue;
      answered = true;
      const { question } = JSON.parse(line);
      // Continuer sans autorisation ne donne que des propositions.
      assert.equal((await post("/api/answer", { questionId: question.id, answer: { values: [question.options[2]] } })).status, 200);
    }
    assert.equal(answered, !write);
    assert.deepEqual([...new Set(calls.filter(({ access }) => access === "workspace-write").map(({ model }) => model))], write ? ["opus"] : []);
  }
});

test("UI équipe : une seule écriture à la fois par dossier, et l'annulation arrête l'équipe", async (t) => {
  let started!: (call: Call) => void;
  const running = new Promise<Call>((resolve) => { started = resolve; });
  const { calls, post } = await start(t, (call) => new Promise((_resolve, reject) => {
    call.signal!.addEventListener("abort", () => reject(new DOMException("Annulé", "AbortError")), { once: true });
    started(call);
  }));
  const controller = new AbortController();
  const response = await post("/api/run", { ...body, permissions: all }, controller.signal);
  const { signal } = await running;
  assert.equal((await post("/api/run", { ...body, permissions: all })).status, 409);
  const aborted = once(signal!, "abort");
  controller.abort();
  await assert.rejects(response.text());
  await aborted;
  assert.equal(calls.length, 1);
});

test("UI équipe : une question nomme l'agent, son contexte et la conséquence de chaque choix", async (t) => {
  let asked = false;
  const { calls, post } = await start(t, (call) => {
    if (isAnalysis(call)) return plan([["M1", "a2"]]);
    if (asked) return done(call);
    asked = true;
    return { status: "question", question: { text: "Quelle cible ?", context: "La maquette en dépend.", kind: "single", options: [{ label: "Mobile", consequence: "Une colonne" }, { label: "Bureau", consequence: "Deux colonnes" }], allowOther: true } };
  });
  const reader = (await post("/api/run", body)).body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (!text.includes('"type":"question"') || !text.endsWith("\n")) text += (await reader.read()).value;
  const record = records(text).find(({ type }) => type === "question");
  assert.deepEqual([record.agentName, record.question.context, record.question.options, record.question.consequences], ["Alice", "La maquette en dépend.", ["Mobile", "Bureau"], ["Une colonne", "Deux colonnes"]]);
  assert.equal((await post("/api/answer", { questionId: record.question.id, answer: { values: ["Mobile"] } })).status, 200);
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += chunk.value;
  assert.match(calls.at(-1)!.prompt, /Mobile/);
  assert.equal(records(text).at(-1).result.status, "succeeded");
});

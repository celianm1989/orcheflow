import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { DialogueQuestion } from "./dialogue.js";
import { OrcheflowError, type Provider } from "./errors.js";
import { launchGuide } from "./launch-guide.js";
import { checkStartup, findProductRoot, installAdvice, installDependencies, runProjectChecks, type ProjectCheck } from "./project-checks.js";
import { runTeam, type TeamEvent, type TeamInput, type TeamOptions } from "./team.js";
import { chooseBuilder, normalizePlan, parsePermissions, parseResume, requestsBuild, type TeamAgent } from "./team-plan.js";

const request = "Crée un projet Hello World dynamique avec Next.js. Fais qu'on puisse interagir avec le texte. À la fin, dis-moi comment lancer le projet.";
const agent = (id: string, provider: Provider, role: string): TeamAgent => ({ id, name: id, description: "", provider, model: "", role: { name: role, instructions: role }, roleDescription: "", instructions: "" });
const po = agent("Paul", "Codex", "Product Owner");
const dev = agent("Dora", "Claude", "Développeur Full Stack");
const qa = agent("Quentin", "Codex", "QA Engineer");
const none = { write: false, commands: false, install: false };
const all = { write: true, commands: true, install: true };

const items = [
  { id: "E1", type: "feature", text: "Créer une application Next.js" }, { id: "E2", type: "feature", text: "Modifier le texte affiché" },
  { id: "E3", type: "explanation", text: "Expliquer le lancement" },
];
const plan = { requestKind: "mixed", items, missions: [
  { id: "M1", agentId: "Dora", title: "Créer l'application", mission: "Crée tout.", kind: "write", items: ["E1", "E2", "E3"] },
  { id: "M2", agentId: "Quentin", title: "Contrôler", mission: "Contrôle.", kind: "review", items: ["E1", "E2"], dependsOn: ["M1"] }] };
const report = (status: string, ids = ["E1", "E2", "E3"], evidence = "Preuve") => ({ status: "done", summary: "Fait", result: "Compte rendu", items: ids.map((id) => ({ id, status: id === "E3" ? "answered" : status, evidence })) });
const manifest = JSON.stringify({ name: "hello", scripts: { dev: "next dev", build: "next build", start: "next start" }, dependencies: { next: "1" } });
const check = (script: ProjectCheck["script"], status: ProjectCheck["status"] = "passed", extra = {}): ProjectCheck => ({ script, status, durationMs: 1, output: `${script} ${status}`, ...extra });

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return root;
}
function put(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
}

interface Call { agent: string; access: string; prompt: string; context: any }
/** Les agents simulés écrivent de vrais fichiers. Les commandes sont simulées et enregistrées dans l'ordre. */
function deliver(root: string, input: Partial<TeamInput>, reply: (call: Call, count: number) => unknown, options: Partial<TeamOptions> & { answers?: number[]; builds?: ProjectCheck[] } = {}) {
  const calls: Call[] = [], events: TeamEvent[] = [], asked: DialogueQuestion[] = [], commands: string[] = [];
  const { answers = [], builds = [], ...rest } = options;
  const run = runTeam({
    task: request, message: request, project: "Projet", root, agents: [po, dev, qa], language: "fr", permissions: none, maxCalls: 8, maxCycles: 2,
    projectContext: { files: [], filesTruncated: false, documents: [] }, ...input,
  }, ({ id }) => async (prompt, _signal, access = "read-only") => {
    const call = { agent: id, access, prompt, context: JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!) };
    calls.push(call);
    const value = await reply(call, calls.filter((other) => other.agent === id).length);
    return typeof value === "string" ? value : JSON.stringify(value);
  }, {
    askUser: async (question) => { asked.push(question); const index = answers.shift(); return index === undefined ? assert.fail(`Question imprévue : ${question.text}`) : { values: [question.options[index]] }; },
    onEvent: (event) => events.push(structuredClone(event)),
    install: async (folder) => { commands.push("install"); mkdirSync(join(folder, "node_modules", "next"), { recursive: true }); return check("install"); },
    checkProject: async () => { commands.push("build"); return [builds.shift() ?? check("build")]; },
    startup: async () => { commands.push("start"); return check("start", "passed", { url: "http://127.0.0.1:1", output: "GET / : HTTP 200\nTexte affiché : Hello World" }); }, ...rest,
  });
  return { run, calls, events, asked, commands };
}
/** Scénario normal : Dora écrit, Quentin contrôle, Paul analyse puis rédige. */
const usual = (root: string) => (call: Call, count: number): unknown => {
  if (call.agent === "Paul") return count === 1 ? plan : "Votre application est prête.";
  if (call.agent === "Dora") put(root, { "package.json": manifest, "app/page.js": `Hello World ${count}` });
  return report("met", call.context.mission.items);
};

test("classification : distingue un ordre de réalisation d'une question ou d'une analyse", () => {
  for (const text of [request, "Crée une application.", "Développe un site.", "Implémente cette fonctionnalité.", "Corrige ce bug.", "Crée les fichiers.", "Ajoute des tests.", "Explique Next.js et crée une petite application", "Peux-tu créer un site ?", "Please build a small web app"]) assert.equal(requestsBuild(text), true, text);
  for (const text of ["Explique-moi Next.js.", "Quelle est la différence entre React et Next.js ?", "Comment fonctionne un composant React ?", "Analyse cette architecture.", "Identifie les risques de ce projet.",
    "Explique comment on crée un projet Next.js", "Propose un plan pour créer une application", "Crée un plan de projet", "Ne crée pas de fichier"]) assert.equal(requestsBuild(text), false, text);
  // Une analyse qui se trompe ne transforme pas la réalisation en réponse textuelle.
  const wrong = normalizePlan(JSON.stringify({ requestKind: "information", items, answer: "Voici le code.", itemReports: [{ id: "E1", status: "met", evidence: "Code fourni" }] }), request, [po, dev, qa], "Paul");
  assert.deepEqual([wrong.requestKind, wrong.missions.map(({ kind, agentId }) => [kind, agentId]), wrong.reports], ["mixed", [["write", "Dora"]], []]);
  const question = normalizePlan(JSON.stringify({ requestKind: "information", items: [items[2]], answer: "Réponse" }), "Explique-moi Next.js.", [po, dev], "Paul");
  assert.deepEqual([question.requestKind, question.needsWrite, question.missions], ["information", false, []]);
  assert.equal(chooseBuilder([po, qa, dev])?.id, "Dora");
});

test("permissions : elles sont explicites et validées, jamais déduites du rôle", () => {
  assert.deepEqual(parsePermissions(undefined), none);
  assert.deepEqual(parsePermissions({ ...all, git: true }), all);
  for (const bad of [null, true, { write: true }, { ...all, install: "oui" }]) assert.equal(parsePermissions(bad), undefined);
});

test("livraison : le produit est créé, installé, construit, démarré, contrôlé, puis expliqué", async (t) => {
  const root = workspace(t);
  const { run, calls, commands, events } = deliver(root, { permissions: all }, usual(root));
  const result = await run;
  assert.ok(existsSync(join(root, "app/page.js")));
  assert.deepEqual(commands, ["install", "build", "start"]);
  assert.deepEqual(calls.map(({ agent, access }) => [agent, access]), [["Paul", "read-only"], ["Dora", "workspace-write"], ["Quentin", "read-only"], ["Paul", "read-only"]]);
  // Le contrôle reçoit les résultats réels, dont le texte affiché par la page.
  assert.match(calls[2].context.checks.at(-1).output, /Hello World/);
  assert.deepEqual([result.status, result.delivery, result.requestKind], ["succeeded", "verified", "mixed"]);
  assert.deepEqual(result.items.slice(0, 2).map(({ stage }) => stage), ["verified", "verified"]);
  assert.match(result.final, /## Lancer le projet/);
  assert.ok(result.final.includes(root));
  assert.match(result.final, /run dev/);
  assert.match(result.final, /localhost:3000/);
  assert.match(result.final, /démarrage réel : réussite/);
  assert.ok(events.some((event) => event.type === "team.files"));
});

test("permission manquante : la question est posée, puis le travail continue sans nouvelle analyse", async (t) => {
  const root = workspace(t);
  const { run, calls, asked, commands, events } = deliver(root, {}, usual(root), { answers: [0] });
  assert.equal((await run).delivery, "verified");
  assert.equal(asked.length, 1);
  assert.equal(calls.filter(({ prompt }) => prompt.includes("analyse de la demande")).length, 1);
  assert.deepEqual(commands, ["install", "build", "start"]);
  assert.deepEqual(events.find((event) => event.type === "team.permissions"), { type: "team.permissions", permissions: all });
});

test("permission limitée : l'écriture seule ne lance rien et ne se présente pas comme vérifiée", async (t) => {
  const first = workspace(t);
  const filesOnly = deliver(first, {}, usual(first), { answers: [1] });
  const result = await filesOnly.run;
  assert.deepEqual([filesOnly.commands, result.status, result.delivery, result.items[0].stage], [[], "partial", "implemented", "implemented"]);
  assert.match(result.final, /faute d’autorisation/);
  // La permission d'installer se demande au moment où elle devient nécessaire.
  const second = workspace(t);
  const later = deliver(second, { permissions: { write: true, commands: false, install: false } }, usual(second), { answers: [0] });
  assert.equal((await later.run).delivery, "verified");
  assert.match(later.asked[0].text, /npm install/);
  const third = workspace(t);
  const refused = deliver(third, {}, (call, count) => call.agent === "Paul" ? count === 1 ? plan : "Proposition." : report("met", call.context.mission.items), { answers: [2] });
  const proposal = await refused.run;
  assert.ok(refused.calls.every(({ access }) => access === "read-only"));
  assert.deepEqual([proposal.status, proposal.delivery, proposal.items[0].status, proposal.items[0].stage], ["partial", "none", "partial", "proposed"]);
});

test("preuve : du code affiché n'est pas un fichier, et un autre agent est chargé de l'écrire", async (t) => {
  const root = workspace(t);
  const { run, calls } = deliver(root, { permissions: all }, (call, count) => {
    if (call.agent === "Paul") return count === 1 ? plan : "Terminé.";
    if (call.agent === "Quentin" && call.access === "workspace-write") put(root, { "package.json": manifest });
    return report("met", call.context.mission.items);
  });
  const result = await run;
  assert.deepEqual(calls.filter(({ access }) => access === "workspace-write").map(({ agent }) => agent), ["Dora", "Quentin"]);
  assert.match(calls.find(({ agent, access }) => agent === "Quentin" && access === "workspace-write")!.prompt, /Aucun fichier n’a encore été écrit/);
  assert.deepEqual(result.changedFiles, ["package.json"]);

  const empty = workspace(t);
  const lied = deliver(empty, { permissions: all, agents: [dev] }, (call, count) => count === 1 ? { ...plan, missions: [plan.missions[0]] } : report("met", call.context.mission.items));
  const nothing = await lied.run;
  assert.deepEqual([nothing.status, nothing.delivery, nothing.items[0].status], ["partial", "none", "unmet"]);
  assert.match(nothing.final, /aucun fichier n’a été créé ni modifié/);
  assert.doesNotMatch(nothing.final, /Lancer le projet/);
});

test("correction : l'erreur réelle du build est transmise, corrigée, puis vérifiée à nouveau", async (t) => {
  const root = workspace(t);
  const { run, calls, commands } = deliver(root, { permissions: all }, usual(root), { builds: [check("build", "failed", { output: "Module introuvable: ./Texte" })] });
  const result = await run;
  const writes = calls.filter(({ access }) => access === "workspace-write");
  assert.equal(writes.length, 2);
  assert.match(writes[1].context.checks.at(-1).output, /Module introuvable/);
  assert.deepEqual(commands, ["install", "build", "build", "start"]);
  assert.deepEqual([result.status, result.delivery, result.correctionCycles], ["succeeded", "verified", 1]);
});

test("blocage annoncé par l'auteur : retenté une fois, sans boucle", async (t) => {
  const root = workspace(t);
  const solo = { ...plan, missions: [plan.missions[0]] };
  const { run, calls } = deliver(root, { permissions: all, agents: [dev], maxCalls: 12, maxCycles: 3 }, (call, count) => {
    if (count === 1) return solo;
    if (call.access === "workspace-write") put(root, { "package.json": manifest, "a.js": String(count) });
    return call.context.mission ? report("blocked", call.context.mission.items, "Outil interdit") : "Fin.";
  });
  const result = await run;
  assert.equal(calls.filter(({ access }) => access === "workspace-write").length, 2);
  assert.deepEqual([result.status, result.items[0].stage], ["partial", "blocked"]);
});

test("poste : un verrouillage de fichiers n'entraîne aucune correction du code", async (t) => {
  const root = workspace(t);
  const { run, calls } = deliver(root, { permissions: all }, usual(root), { install: async () => check("install", "failed", { environment: true, output: "npm error code EPERM" }) });
  const result = await run;
  assert.equal(calls.filter(({ access }) => access === "workspace-write").length, 1);
  assert.equal(result.status, "partial");
  assert.match(result.final, /npm install — échec[\s\S]*utilisés par un autre programme/);
  assert.match(installAdvice("C:\\Users\\x\\OneDrive\\p", check("install", "failed", { output: "npm error code ENOTEMPTY" })), /OneDrive, cause probable/);
});

test("budget puis reprise : l'état est conservé et la suite ne refait pas l'analyse", async (t) => {
  const root = workspace(t);
  const short = deliver(root, { permissions: all, maxCalls: 3 }, (call, count) => call.agent === "Paul" ? count === 1 ? plan : "Début." : (put(root, { "package.json": manifest }), { ...report("met", ["E1"]), items: [{ id: "E1", status: "met", evidence: "x" }, { id: "E2", status: "unmet", evidence: "Champ absent" }] }));
  const before = await short.run;
  // Le dernier appel reste réservé à la réponse : le contrôle n'a pas pu avoir lieu.
  assert.equal(short.calls.length, 2);
  assert.deepEqual([before.status, before.delivery], ["partial", "incomplete"]);
  assert.match(before.final, /Plafond de 3 appels[\s\S]*Reprendre le travail/);

  const resume = parseResume(JSON.parse(JSON.stringify({ ...before })), [po, dev, qa])!;
  assert.equal(resume.items.find(({ id }) => id === "E1")?.status, "met");
  const next = deliver(root, { permissions: all, resume }, (call) => {
    if (call.agent === "Dora") put(root, { "app/page.js": "champ" });
    return call.context.mission ? report("met", call.context.mission.items) : "Terminé.";
  });
  const after = await next.run;
  assert.ok(!next.calls.some(({ prompt }) => prompt.includes("analyse de la demande")));
  assert.deepEqual(next.calls[0].context.mission.items, ["E2", "E3"]);
  // L'agent reçoit les vérifications faites avant sa mission.
  assert.ok(next.calls[0].context.checks.length > 0);
  assert.deepEqual([after.status, after.delivery, after.changedFiles.includes("package.json")], ["succeeded", "verified", true]);
  for (const path of ["../x", "C:\\x", "/x", "a/../../x"]) assert.equal(parseResume({ ...before, changedFiles: [path] }, [dev]), undefined, path);
});

test("lancement : les instructions suivent les fichiers réels", async (t) => {
  const root = workspace(t);
  assert.equal(await launchGuide(root, [], [], "fr"), undefined);
  put(root, { "web/index.html": "<h1>x</h1>", "app/package.json": JSON.stringify({ scripts: { dev: "vite --port 4000" }, dependencies: { vite: "1" }, engines: { node: ">=20" } }), "app/.env.example": "API_URL=secret-exemple\n" });
  assert.match((await launchGuide(join(root, "web"), [], [], "fr"))!, /Ouvrez `index\.html`/);
  const guide = (await launchGuide(join(root, "app"), [check("build")], ["Saisir un texte"], "fr", "win32"))!;
  assert.match(guide, /npm\.cmd install\nnpm\.cmd run dev/);
  assert.match(guide, /localhost:4000[\s\S]*Saisir un texte[\s\S]*npm run build : réussite/);
  assert.match(guide, /Node\.js >=20/);
  assert.match(guide, /`API_URL`/);
  assert.doesNotMatch(guide, /secret-exemple/);
  assert.equal(findProductRoot(root, ["app/src/a.js", "app/package.json"]), join(root, "app"));
  assert.equal(findProductRoot(root, ["app/src/a.js"]), join(root, "app"));
  assert.equal(findProductRoot(root, ["../dehors/package.json"]), root);
});

test("installation : un fichier verrouillé est retenté une fois, une dépendance inexistante ne l'est pas", async () => {
  for (const [code, attempts, environment] of [["EPERM", 2, true], ["E404", 1, undefined], ["ENOTFOUND", 1, true]] as const) {
    let count = 0;
    const result = await installDependencies(".", undefined, undefined, 1, async () => { count++; return check("install", "failed", { output: `npm error code ${code}` }); });
    assert.deepEqual([count, result.environment], [attempts, environment], code);
  }
});

test("démarrage réel : un serveur répond puis s'arrête, un plantage est un échec", { timeout: 60_000 }, async (t) => {
  const [good, bad] = [workspace(t), workspace(t)];
  put(good, { "package.json": JSON.stringify({ scripts: { start: "node server.js", test: "echo \"Error: no test specified\" && exit 1" } }),
    "server.js": "require('http').createServer((q,r)=>r.end('<script>x</script><h1>Hello World</h1>')).listen(process.env.PORT,'127.0.0.1')" });
  put(bad, { "package.json": JSON.stringify({ scripts: { start: "node server.js" } }), "server.js": "throw new Error('panne volontaire')" });
  const [up, down] = await Promise.all([checkStartup(good, false), checkStartup(bad, false)]);
  assert.equal(up?.status, "passed", up?.output);
  assert.match(up!.output, /HTTP 200\nTexte affiché : Hello World$/);
  await assert.rejects(fetch(up!.url!));
  assert.equal(down?.status, "failed");
  assert.match(down!.output, /panne volontaire/);
  assert.deepEqual(await runProjectChecks(good), []);
});

test("aucun fichier écrit : le contrôle attend que le produit existe", async (t) => {
  const root = workspace(t);
  const { run, calls, commands } = deliver(root, { permissions: all }, (call, count) =>
    call.agent === "Dora" && count === 1 ? report("blocked", undefined, "Écriture refusée")
      : call.access === "workspace-write" ? (put(root, { "package.json": manifest, "app/page.js": "Hello World" }), report("met", call.context.mission.items))
        : usual(root)(call, count));
  const result = await run;
  const reviews = calls.map(({ prompt }, index) => prompt.includes("Étape : mission de contrôle.") ? index : -1).filter((index) => index >= 0);
  const lastWrite = calls.map(({ access }) => access).lastIndexOf("workspace-write");
  assert.ok(reviews.length === 1 && reviews[0] > lastWrite, JSON.stringify(calls.map(({ agent, access }) => [agent, access])));
  assert.deepEqual([result.delivery, commands], ["verified", ["install", "build", "start"]]);
});

test("checks projet : lance uniquement les scripts reconnus déclarés et s’arrête au premier échec", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-project-checks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "test", typecheck: "typecheck", arbitrary: "ignored", build: "build" } }));
  const executed: string[] = [];
  const result = await runProjectChecks(root, undefined, async (_root, script) => {
    executed.push(script);
    return { script, status: "failed", exitCode: 1, durationMs: 1, output: "token=private-value" };
  });
  assert.deepEqual(executed, ["test"]);
  assert.equal(result[0].status, "failed");
});

test("checks projet : ignore proprement un projet sans package.json", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-no-manifest-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(await runProjectChecks(root), []);
});

const solo = { ...plan, missions: [plan.missions[0]] };
test("definition of done : un contrôle réservé à l'utilisateur arrête l'équipe sans être présenté comme acquis", async (t) => {
  const root = workspace(t);
  const { run, calls } = deliver(root, { permissions: all, agents: [dev], maxCalls: 30, maxCycles: 30 }, (call, count) => {
    if (count === 1) return solo;
    if (call.access !== "workspace-write") return "Fin.";
    put(root, { "package.json": manifest, "a.js": String(count) });
    const value = report("met");
    return { ...value, items: value.items.map((entry) => entry.id === "E2" ? { ...entry, status: "partial", manualCheck: "Regarder le rendu à l’écran." } : entry) };
  });
  const result = await run;
  assert.equal(calls.filter(({ access }) => access === "workspace-write").length, 1);
  assert.deepEqual([result.stop.reason, result.status, result.delivery, result.items[1].status], ["manual-checks", "partial", "verified", "partial"]);
  assert.match(result.final, /à contrôler par vous : Regarder le rendu/);
  const resume = parseResume(JSON.parse(JSON.stringify(result)), [dev])!;
  assert.equal(resume.items[1].manualCheck, "Regarder le rendu à l’écran.");
  assert.equal(resume.items[1].status, "partial");
});

test("definition of done : les corrections continuent tant qu'elles avancent, puis l'arrêt est « terminé »", async (t) => {
  const root = workspace(t);
  const many = ["E1", "E2", "E3", "E4", "E5"].map((id) => ({ id, type: "feature", text: `Fonction ${id}` }));
  const { run, events } = deliver(root, { permissions: all, agents: [dev], maxCalls: 30, maxCycles: 30 }, (call, count) => {
    if (count === 1) return { requestKind: "build", items: many, missions: [{ ...plan.missions[0], items: many.map(({ id }) => id) }] };
    if (call.access !== "workspace-write") return "Fin.";
    put(root, { "package.json": manifest, "a.js": String(count) });
    return { ...report("met"), items: call.context.mission.items.map((id: string, index: number) => ({ id, status: index ? "unmet" : "met", evidence: "x" })) };
  });
  const result = await run;
  assert.deepEqual([result.stop.reason, result.status, result.correctionCycles], ["done", "succeeded", 4]);
  const budget = events.filter((event) => event.type === "team.budget");
  assert.deepEqual(budget.at(-1), { type: "team.budget", calls: result.calls, maxCalls: 30, correctionCycles: 4 });
});

test("arrêt : chaque limite donne sa raison, et un contrôle manuel ne cache pas un échec", async (t) => {
  const stopped = async (input: Partial<TeamInput>, options = {}, manualCheck = false) => {
    const root = workspace(t);
    const { run } = deliver(root, { permissions: all, agents: [dev], ...input }, (call, count) => {
      if (count === 1) return solo;
      if (call.access !== "workspace-write") return "Fin.";
      put(root, { "package.json": manifest, "a.js": String(count) });
      const value = report(manualCheck ? "partial" : "unmet");
      return manualCheck ? { ...value, items: value.items.map((entry) => ({ ...entry, manualCheck: "Regarder." })) } : value;
    }, options);
    return (await run).stop;
  };
  assert.equal((await stopped({ maxCalls: 3 })).reason, "call-limit");
  assert.equal((await stopped({ maxCycles: 0 })).reason, "cycle-limit");
  assert.equal((await stopped({ maxCalls: 30, maxCycles: 30 })).reason, "no-progress");
  assert.equal((await stopped({ maxCalls: 30, maxCycles: 30 }, { checkProject: async () => [check("test", "failed")] }, true)).reason, "no-progress");
  assert.equal((await stopped({ permissions: none }, { answers: [2] })).reason, "no-permission");
});

test("arrêt : une écriture interrompue est expliquée sans cause brute", async (t) => {
  const root = workspace(t);
  const { run } = deliver(root, { permissions: all, agents: [dev] }, (call, count) => {
    if (count === 1) return solo;
    if (call.access !== "workspace-write") return "Fin.";
    put(root, { "a.js": "début" });
    throw new OrcheflowError("AGENT_TIMEOUT", { provider: "Claude", timeoutMs: 600_000, cause: new Error("SECRET") });
  });
  const { stop } = await run;
  assert.equal(stop.reason, "agent-failed");
  assert.match(stop.text, /AGENT_TIMEOUT[\s\S]*Reprendre le travail/);
  assert.doesNotMatch(stop.text, /SECRET/);
});

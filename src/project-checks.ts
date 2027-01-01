import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { addAbortListener, once } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stopChild } from "./connectors/run-cli.js";
import { isRecord } from "./errors.js";
import { redact } from "./redact.js";

export interface ProjectCheck {
  /** « reproduction » : le seul test qui reproduit le bug signalé. */
  readonly script: "install" | "reproduction" | "test" | "typecheck" | "build" | "start";
  /** « inconclusive » : la commande tourne, mais rien ne permet de conclure. Ce n'est ni une réussite, ni un défaut. */
  readonly status: "passed" | "failed" | "timed-out" | "cancelled" | "inconclusive";
  readonly exitCode?: number | null;
  readonly durationMs: number;
  readonly output: string;
  /** L'échec vient du poste ou du réseau : modifier le projet ne le corrigerait pas. */
  readonly environment?: boolean;
  /** Adresse qui a répondu pendant le contrôle du démarrage. */
  readonly url?: string;
}
/** Vérification lancée ou terminée par Orcheflow, pour le suivi de l'avancement. */
export type CheckStep = { type: "check"; script: ProjectCheck["script"]; result?: ProjectCheck } | { type: "no-checks" };
type Script = "test" | "typecheck" | "build";
type OnCheck = (script: ProjectCheck["script"], result?: ProjectCheck) => void;

const supported = ["test", "typecheck", "build"] as const;
const timeoutMs = 180_000;
const installTimeoutMs = 600_000;
const startTimeoutMs = 90_000;
const stopGraceMs = 2_500;
const outputLimit = 2_000;
/** Verrouillage de fichiers, souvent par OneDrive ou un antivirus sous Windows. */
const lockedCodes = ["EPERM", "ENOTEMPTY", "EBUSY", "EACCES"];
const networkCodes = ["ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ERR_SOCKET_TIMEOUT"];

/** La fin d'une sortie contient l'erreur, sauf pour npm install, qui commence par son code. */
function safeOutput(value: string): string {
  const start = value.search(/npm (?:error|ERR!) code /);
  return start < 0 ? redact(value).slice(-outputLimit) : redact(value.slice(start)).slice(0, outputLimit);
}
// Les couleurs coupent les adresses affichées par certains serveurs.
const plain = (value: string) => value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

/** Dossiers où le code d'une copie isolée peut écrire. Sans eux, les scripts s'exécutent avec l'environnement du serveur. */
export interface Confinement { writable: readonly string[]; temporary: string }

/** Identifiants et réglages des agents : le code du projet n'en a pas besoin. */
const privateVariable = /secret|credential|passw|token|api_?key|^(claude|anthropic|openai|codex|orcheflow|aws|azure|gh|github|npm_config__?auth)/i;

/**
 * Environnement du code exécuté dans une copie isolée : écriture limitée à la copie, réseau limité à ce poste.
 * Les processus Node lancés par ce code héritent des mêmes limites.
 */
export function confinedEnvironment({ writable, temporary }: Confinement, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const quoted = (option: string) => `"${option.replaceAll("\\", "/").replaceAll('"', '\\"')}"`;
  // NODE_TEST_CONTEXT ferait réussir « node --test » sans exécuter un seul test.
  const env = Object.fromEntries(Object.entries(source).filter(([name]) => !privateVariable.test(name) && !/^(node_options|node_test_context|temp|tmp|tmpdir)$/i.test(name)));
  return {
    ...env, TEMP: temporary, TMP: temporary, TMPDIR: temporary,
    npm_config_cache: join(temporary, "npm-cache"), npm_config_update_notifier: "false",
    NODE_OPTIONS: [
      "--permission", "--allow-fs-read=*", ...[...writable, temporary].map((folder) => quoted(`--allow-fs-write=${folder}`)),
      "--allow-child-process", "--allow-worker", "--allow-addons", "--disable-warning=SecurityWarning",
      quoted(`--require=${fileURLToPath(new URL("./network-guard.cjs", import.meta.url))}`),
    ].join(" "),
  };
}

const options = (root: string, env: NodeJS.ProcessEnv = {}, confinement?: Confinement) => ({
  cwd: root, windowsHide: true, stdio: "pipe" as const,
  env: { ...(confinement ? confinedEnvironment(confinement) : process.env), NO_COLOR: "1", ...env },
});

/** `command` vient toujours d'Orcheflow, jamais d'un modèle. */
function spawnNpm(root: string, command: string, env?: NodeJS.ProcessEnv, confinement?: Confinement): ChildProcessWithoutNullStreams {
  const [file, args] = process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", `npm.cmd ${command}`]] : ["npm", command.split(" ")];
  return spawn(file, args, options(root, env, confinement));
}

const runNpm = (root: string, script: ProjectCheck["script"], command: string, signal?: AbortSignal, delayMs = timeoutMs, env?: NodeJS.ProcessEnv, confinement?: Confinement): Promise<ProjectCheck> =>
  capture(script, () => spawnNpm(root, command, env, confinement), signal, delayMs);

/** Lance une commande bornée : délai, annulation, sortie capturée. `inspect` lit la sortie entière conservée, avant sa réduction. */
async function capture(script: ProjectCheck["script"], start: () => ChildProcessWithoutNullStreams, signal?: AbortSignal, delayMs = timeoutMs, inspect?: (output: string) => void): Promise<ProjectCheck> {
  const started = Date.now();
  if (signal?.aborted) return { script, status: "cancelled", durationMs: 0, output: "" };
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = start();
    } catch (error) {
      resolve({ script, status: "failed", durationMs: Date.now() - started, output: error instanceof Error ? error.message : "Échec de démarrage." });
      return;
    }
    let output = "";
    let settled = false;
    let outcome: ProjectCheck["status"] | undefined;
    let stopTimer: NodeJS.Timeout | undefined;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stopTimer) clearTimeout(stopTimer);
      abortListener?.[Symbol.dispose]();
      inspect?.(plain(output));
      resolve({ script, status: outcome ?? (code === 0 ? "passed" : "failed"), exitCode: code,
        durationMs: Date.now() - started, output: safeOutput(plain(output)) });
    };
    const terminate = (status: "timed-out" | "cancelled") => {
      if (settled || outcome) return;
      outcome = status;
      stopChild(child);
      stopTimer = setTimeout(() => finish(null), stopGraceMs);
    };
    const timer = setTimeout(() => terminate("timed-out"), delayMs);
    const abort = () => terminate("cancelled");
    const abortListener = signal ? addAbortListener(signal, abort) : undefined;
    const collect = (chunk: string) => { output = `${output}${chunk}`.slice(-outputLimit * 8); };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.stdin.on("error", () => {});
    child.stdin.end();
    child.once("error", (error) => { output = error.message; outcome = "failed"; });
    child.once("close", finish);
    if (signal?.aborted) abort();
  });
}

// CI évite qu'un outil de test reste en attente de modifications.
const runScript = (root: string, script: Script, signal?: AbortSignal, confinement?: Confinement) =>
  runNpm(root, script, `run ${script}`, signal, timeoutMs, script === "test" ? { CI: "1" } : undefined, confinement);

export interface Manifest { raw: string; name?: string; scripts: Record<string, string>; dependencies: string[]; node?: string }

/** Rien si le dossier n'a pas de package.json. Un manifeste illisible est une erreur, pas une absence. */
export async function readManifest(root: string): Promise<Manifest | undefined> {
  let raw: string;
  try { raw = await readFile(join(root, "package.json"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Le manifeste package.json est invalide ou illisible.", { cause: error });
  }
  let value: unknown;
  try { value = JSON.parse(raw.replace(/^\uFEFF/, "")); }
  catch (error) { throw new Error("Le manifeste package.json est invalide ou illisible.", { cause: error }); }
  const table = (item: unknown) => isRecord(item) ? item : {};
  const { name, scripts, dependencies, devDependencies, engines } = table(value);
  return {
    raw, ...(typeof name === "string" ? { name } : {}),
    scripts: Object.fromEntries(Object.entries(table(scripts)).filter((entry): entry is [string, string] => typeof entry[1] === "string" && !/no test specified/.test(entry[1]))),
    dependencies: Object.keys({ ...table(dependencies), ...table(devDependencies) }),
    ...(typeof table(engines).node === "string" ? { node: table(engines).node as string } : {}),
  };
}

/**
 * Dossier du produit : celui du manifeste créé ou modifié par l'équipe, sinon la racine si elle a un manifeste,
 * sinon le manifeste le plus proche des fichiers modifiés. Ne sort jamais du dossier de travail.
 */
export function findProductRoot(root: string, changedFiles: readonly string[]): string {
  const inside = (path: string) => { const local = relative(root, path); return local !== ".." && !local.startsWith(`..${sep}`); };
  const depth = (path: string) => path.split("/").length;
  const paths = [...changedFiles].filter((path) => inside(join(root, path))).sort((a, b) => depth(a) - depth(b));
  const manifest = paths.find((path) => /(^|\/)package\.json$/.test(path) && existsSync(join(root, path)));
  if (manifest) return dirname(join(root, manifest));
  if (existsSync(join(root, "package.json"))) return root;
  for (const path of paths) {
    for (let folder = dirname(join(root, path)); folder !== root && inside(folder); folder = dirname(folder)) {
      if (existsSync(join(folder, "package.json"))) return folder;
    }
  }
  const page = paths.find((path) => /(^|\/)index\.html$/.test(path));
  return page ? dirname(join(root, page)) : root;
}

/** Vrai s'il manque une dépendance déclarée : les scripts échoueraient sans rien prouver. Comme Node, cherche aussi dans les dossiers parents. */
export async function missingDependencies(root: string): Promise<boolean> {
  const manifest = await readManifest(root).catch(() => undefined);
  return manifest?.dependencies.some((name) => {
    for (let folder = root; ; folder = dirname(folder)) {
      if (existsSync(join(folder, "node_modules", name))) return false;
      if (dirname(folder) === folder) return true;
    }
  }) ?? false;
}

/** Lance `npm install` dans le dossier du produit. Un fichier verrouillé mérite une seconde tentative, pas une correction du code. */
export async function installDependencies(root: string, signal?: AbortSignal, onCheck?: OnCheck, retryDelayMs = 4_000, execute = runNpm): Promise<ProjectCheck> {
  onCheck?.("install");
  const code = (check: ProjectCheck) => /npm (?:error|ERR!) code (\w+)/.exec(check.output)?.[1] ?? "";
  const install = () => execute(root, "install", "install --no-audit --no-fund", signal, installTimeoutMs);
  let result = await install();
  if (result.status === "failed" && lockedCodes.includes(code(result))) {
    await sleep(retryDelayMs, undefined, { signal }).catch(() => {});
    result = await install();
  }
  if (result.status === "timed-out" || (result.status === "failed" && [...lockedCodes, ...networkCodes].includes(code(result)))) {
    result = { ...result, environment: true };
  }
  onCheck?.("install", result);
  return result;
}

/** Conseil adapté à un échec d'installation dû au poste. */
export function installAdvice(root: string, { output, status }: ProjectCheck, english = false): string {
  const locked = lockedCodes.some((code) => output.includes(`code ${code}`));
  if (!locked) {
    return status === "timed-out" ? (english ? "npm install took too long." : "npm install a dépassé le délai prévu.")
      : english ? "npm could not reach its registry. Check the connection, then resume." : "npm n’a pas pu joindre son registre. Vérifiez la connexion, puis reprenez.";
  }
  const synced = /onedrive/i.test(root);
  return english
    ? `npm install was refused access to files that another program is using.${synced ? " This folder is synchronised by OneDrive, a likely cause: pause OneDrive or use a folder outside it, then resume." : " Close the programs using this folder, then resume."}`
    : `npm install n’a pas pu modifier des fichiers utilisés par un autre programme.${synced ? " Ce dossier est synchronisé par OneDrive, cause probable : suspendez OneDrive ou choisissez un dossier hors de OneDrive, puis reprenez." : " Fermez les programmes qui utilisent ce dossier, puis reprenez."}`;
}

/** Runs only recognized npm scripts that the selected project already declares. */
export async function runProjectChecks(
  root: string,
  signal?: AbortSignal,
  execute: typeof runScript = runScript,
  onCheck?: OnCheck,
  confinement?: Confinement,
): Promise<ProjectCheck[]> {
  const scripts = (await readManifest(root))?.scripts ?? {};
  const results: ProjectCheck[] = [];
  for (const script of supported) {
    if (!(script in scripts)) continue;
    if (signal?.aborted) {
      results.push({ script, status: "cancelled", durationMs: 0, output: "" });
      break;
    }
    onCheck?.(script);
    const result = await execute(root, script, signal, confinement);
    onCheck?.(script, result);
    results.push(result);
    if (result.status !== "passed") break;
  }
  return results;
}

/** Test désigné par un agent. Le fichier et le nom restent des arguments : aucun ne passe par un interpréteur de commandes. */
export interface TestTarget { file: string; name?: string; expectedFailure: string }
export interface TargetedRun { check: ProjectCheck; command: string; /** L'échec porte le message annoncé, et non une erreur de chargement ou de syntaxe. */ expectedFailureFound: boolean }

const targetedTimeoutMs = 120_000;
const controlCharacters = /[\x00-\x1f\x7f]/;

export function parseTestTarget(value: unknown): TestTarget | undefined {
  if (!isRecord(value) || typeof value.file !== "string" || typeof value.expectedFailure !== "string") return;
  const file = value.file.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const expectedFailure = value.expectedFailure.trim();
  if (!file || file.length > 300 || /^[-/]|:|(^|\/)\.\.(\/|$)|(^|\/)node_modules(\/|$)/.test(file) || !/\.[cm]?[jt]sx?$/.test(file) ||
      [file, name, expectedFailure].some((text) => controlCharacters.test(text)) || name.length > 200 || expectedFailure.length < 8 || expectedFailure.length > 300) return;
  return { file, ...(name ? { name } : {}), expectedFailure };
}

/** Dossier du package.json le plus proche du fichier, sans sortir de la racine. */
export function packageRoot(root: string, file: string): string {
  for (let folder = dirname(join(root, file)); folder !== root && folder.startsWith(root + sep); folder = dirname(folder)) {
    if (existsSync(join(folder, "package.json"))) return folder;
  }
  return root;
}

function installedModule(root: string, path: string): string | undefined {
  for (let folder = root; ; folder = dirname(folder)) {
    const file = join(folder, "node_modules", path);
    if (existsSync(file)) return file;
    if (dirname(folder) === folder) return;
  }
}

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Arguments de Node pour lancer un seul test avec l'outil que le projet déclare. Rien si cet outil n'est pas reconnu. */
export function targetedTestArguments(root: string, script: string | undefined, { file, name }: Pick<TestTarget, "file" | "name">): string[] | undefined {
  const words = (script ?? "node --test").trim().split(/\s+/);
  const pattern = name ? escapePattern(name) : undefined;
  const has = (tool: string) => words.some((word) => word === tool);
  if (has("vitest")) {
    const tool = installedModule(root, "vitest/vitest.mjs");
    return tool ? [tool, "run", file, ...(pattern ? ["-t", pattern] : [])] : undefined;
  }
  if (has("jest")) {
    const tool = installedModule(root, "jest/bin/jest.js");
    return tool ? [tool, "--runTestsByPath", file, ...(pattern ? ["-t", pattern] : [])] : undefined;
  }
  if (!["node", "tsx"].includes(words[0]) || !has("--test") || /[&|;<>]/.test(script ?? "")) return;
  const tool = words[0] === "tsx" ? installedModule(root, "tsx/dist/cli.mjs") : undefined;
  if (words[0] === "tsx" && !tool) return;
  // Seuls les chargeurs et les conditions du script sont repris : ses fichiers et ses filtres désignent d'autres tests.
  const kept = words.flatMap((word, index) => /^--(import|require|loader|conditions)=/.test(word) || /^--experimental-[\w-]+$/.test(word) ? [word]
    : /^(--import|--require|-r|--loader|--conditions|-C)$/.test(word) && words[index + 1] ? [word, words[index + 1]] : []);
  return [...(tool ? [tool] : []), ...kept, "--test", "--test-reporter=spec", ...(pattern ? [`--test-name-pattern=${pattern}`] : []), file];
}

/** Lance uniquement le test désigné. `file` est relatif à `root`, dossier de la copie ou du projet. */
export async function runTargetedTest(root: string, target: TestTarget, signal?: AbortSignal, confinement?: Confinement, delayMs = targetedTimeoutMs): Promise<TargetedRun> {
  const product = packageRoot(root, target.file);
  const file = relative(product, join(root, target.file)).replaceAll("\\", "/");
  const refuse = (output: string): TargetedRun => ({ check: { script: "reproduction", status: "inconclusive", durationMs: 0, output }, command: "", expectedFailureFound: false });
  let manifest: Manifest | undefined;
  try { manifest = await readManifest(product); } catch (error) { return refuse(error instanceof Error ? error.message : ""); }
  const args = targetedTestArguments(product, manifest?.scripts.test, { file, name: target.name });
  if (!args) return refuse("L’outil de test de ce projet n’est pas pris en charge pour une exécution ciblée, ou n’est pas installé. Outils reconnus : node --test, tsx --test, vitest et jest.");
  let full = "";
  const check = await capture("reproduction", () => spawn(process.execPath, args, options(product, { CI: "1" }, confinement)), signal, delayMs, (output) => { full = output; });
  const shown = args.map((arg) => { const local = relative(product, arg); return arg.includes("node_modules") && !local.startsWith("..") ? local : arg; });
  return {
    check, command: ["node", ...shown.map((arg) => /[\s"]/.test(arg) ? JSON.stringify(arg) : arg)].join(" "),
    expectedFailureFound: check.status === "failed" && full.includes(target.expectedFailure) && !/\b(SyntaxError|ERR_MODULE_NOT_FOUND|Cannot find module)\b/.test(full),
  };
}

/** Commande qui lance le produit. `start` exige souvent une construction préalable. */
export function startScript({ scripts }: Manifest, built: boolean): "start" | "dev" | undefined {
  return scripts.start && (built || !scripts.build) ? "start" : scripts.dev ? "dev" : scripts.start ? "start" : undefined;
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** Texte visible d'une page, transmis comme preuve à l'agent qui contrôle. */
function pageText(html: string): string {
  return html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
}

/** Démarre réellement le produit sur un port libre, attend une réponse HTTP locale, puis arrête tout. */
export async function checkStartup(root: string, built: boolean, signal?: AbortSignal, onCheck?: OnCheck, limitMs = startTimeoutMs, confinement?: Confinement): Promise<ProjectCheck | undefined> {
  const manifest = await readManifest(root);
  const script = manifest && startScript(manifest, built);
  if (!script || signal?.aborted) return;
  onCheck?.("start");
  const started = Date.now();
  const port = await freePort();
  // Next.js écoute sinon sur toutes les interfaces, donc sur le réseau local.
  const local = /\bnext\b/.test(manifest.scripts[script]) ? " -- -H 127.0.0.1" : "";
  const child = spawnNpm(root, `run ${script}${local}`, { PORT: String(port), HOST: "127.0.0.1", BROWSER: "none" }, confinement);
  let output = "";
  let exit: { code: number | null } | undefined;
  const collect = (chunk: string) => { output = `${output}${chunk}`.slice(-outputLimit * 8); };
  child.stdout.setEncoding("utf8").on("data", collect);
  child.stderr.setEncoding("utf8").on("data", collect);
  child.stdin.on("error", () => {});
  child.stdin.end();
  const closed = new Promise<void>((resolve) => {
    child.once("error", (error) => { output = error.message; exit ??= { code: null }; resolve(); });
    child.once("close", (code) => { exit ??= { code }; resolve(); });
  });
  const result = (status: ProjectCheck["status"], text: string, extra: Partial<ProjectCheck> = {}): ProjectCheck =>
    ({ script: "start", status, durationMs: Date.now() - started, output: redact(text).slice(0, outputLimit), ...extra });
  const probe = async (): Promise<ProjectCheck> => {
    while (Date.now() - started < limitMs) {
      if (signal?.aborted) return result("cancelled", "");
      if (exit) return exit.code === 0 ? result("passed", `npm run ${script} s’est terminé avec le code 0.\n${safeOutput(plain(output))}`, { exitCode: 0 })
        : result("failed", safeOutput(plain(output)), { exitCode: exit.code });
      const announced = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+/.exec(plain(output))?.[0];
      for (const url of new Set([`http://127.0.0.1:${port}`, ...(announced ? [announced] : [])])) {
        try {
          const response = await fetch(`${url}/`, { redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]) });
          const text = pageText(await response.text());
          const line = `GET / : HTTP ${response.status}${text ? `\nTexte affiché : ${text}` : ""}`;
          return result(response.status < 400 ? "passed" : response.status < 500 ? "inconclusive" : "failed", response.status < 500 ? line : `${line}\n${safeOutput(plain(output))}`, { url });
        } catch { /* Le serveur n'écoute pas encore. */ }
      }
      await sleep(400, undefined, { signal }).catch(() => {});
    }
    return result("inconclusive", `npm run ${script} tourne toujours, sans réponse HTTP locale.\n${safeOutput(plain(output))}`);
  };
  let check: ProjectCheck;
  try { check = await probe(); }
  finally {
    if (!exit) stopChild(child);
    // Les fichiers doivent être libérés avant une correction.
    const grace = new AbortController();
    await Promise.race([closed, sleep(5_000, undefined, { signal: grace.signal }).catch(() => {})]);
    grace.abort();
  }
  onCheck?.("start", check);
  return check;
}

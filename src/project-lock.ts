import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export type Interface = "web" | "terminal";
/** Ce que les autres processus peuvent savoir du détenteur. Ni chemin, ni demande. */
export interface LockOwner {
  interface?: Interface;
  /** « retained » : l'arrêt d'un agent autorisé à écrire n'a pas été confirmé. */
  operation: "run" | "apply" | "retained";
  sessionId?: string;
}
export interface ProjectLock { owner: LockOwner; release(): Promise<void> }

/** Un même dossier a une seule clé, quelle que soit sa casse sous Windows. */
export function projectKey(root: string, requireExisting = false): string {
  let canonical = root;
  try {
    canonical = realpathSync(root);
    if (requireExisting && !statSync(canonical).isDirectory()) throw new Error();
  } catch (error) { if (requireExisting) throw error; }
  return process.platform === "win32" ? canonical.toLocaleLowerCase("en-US") : canonical;
}

/**
 * Un canal nommé Windows n'a qu'un propriétaire et disparaît avec son processus : aucun verrou ne survit à un arrêt brutal.
 * Ailleurs, une socket locale joue ce rôle.
 */
function address(key: string): string {
  const name = `orcheflow-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
  return process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
}

/** Détenteur actuel, ou undefined si le dossier est libre. Un détenteur muet reste un détenteur. */
export function lockOwner(key: string): Promise<LockOwner | undefined> {
  return new Promise((resolve) => {
    let text = "";
    const socket = connect(address(key));
    const finish = (owner?: LockOwner) => { clearTimeout(timer); socket.destroy(); resolve(owner); };
    const timer = setTimeout(() => finish({ operation: "run" }), 1_500);
    socket.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; });
    socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code === "ENOENT" || error.code === "ECONNREFUSED" ? undefined : { operation: "run" }));
    socket.once("end", () => { try { finish(JSON.parse(text) as LockOwner); } catch { finish({ operation: "run" }); } });
  });
}

function listen(path: string, owner: LockOwner, sockets: Set<Socket>): Promise<Server | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {}).once("close", () => sockets.delete(socket));
      socket.end(JSON.stringify(owner));
    });
    server.once("error", (error: NodeJS.ErrnoException) => error.code === "EADDRINUSE" || error.code === "EACCES" ? resolve(undefined) : reject(error));
    server.listen(path, () => resolve(server));
  });
}

/**
 * Réserve un dossier pour une exécution ou une application, entre tous les processus Orcheflow de ce poste.
 * Une application en cours est brève : `waitMs` permet de l'attendre. Une exécution ne s'attend pas.
 */
export async function acquireProjectLock(key: string, owner: LockOwner, waitMs = 0): Promise<{ lock: ProjectLock } | { busy: LockOwner }> {
  const path = address(key);
  const sockets = new Set<Socket>();
  const started = Date.now();
  for (;;) {
    const server = await listen(path, owner, sockets);
    if (server) {
      // Le verrou ne doit pas, à lui seul, garder le processus ouvert.
      server.unref();
      return { lock: { owner, release: () => new Promise((resolve) => { server.close(() => resolve()); for (const socket of sockets) socket.destroy(); }) } };
    }
    const busy = await lockOwner(key);
    const elapsed = Date.now() - started;
    if (busy && (busy.operation !== "apply" || elapsed >= waitMs)) return { busy };
    // Sans détenteur, le canal finit de se fermer.
    if (!busy && elapsed >= Math.max(waitMs, 2_000)) return { busy: { operation: "run" } };
    if (!busy && process.platform !== "win32") await unlink(path).catch(() => {});
    await sleep(40);
  }
}

export function busyMessage({ interface: holder, operation }: LockOwner): string {
  const who = holder === "web" ? "L’interface web" : holder === "terminal" ? "Un terminal" : "Un autre processus Orcheflow";
  if (operation === "retained") return `${who} garde ce projet verrouillé après un arrêt non confirmé de l’agent autorisé à écrire. Redémarrez ce processus avant de continuer.`;
  return `${who} ${operation === "apply" ? "applique déjà un changement dans" : "travaille déjà sur"} ce projet. Vous pouvez consulter la session, et réessayer ensuite.`;
}

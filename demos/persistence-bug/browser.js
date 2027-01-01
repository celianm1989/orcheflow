import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Chrome ou Edge déjà installé. CHROME_PATH désigne un autre emplacement. */
export function findBrowser() {
  const programs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  return [
    process.env.CHROME_PATH,
    ...programs.flatMap((folder) => [
      join(folder, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(folder, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find((path) => path && existsSync(path));
}

/**
 * Ouvre une page dans un vrai navigateur sans fenêtre, avec un profil vide.
 * `evaluate` exécute une expression dans la page, `reload` recharge et attend la fin du chargement.
 */
export async function openPage(url) {
  const browser = findBrowser();
  if (!browser) throw new Error('Aucun navigateur trouvé. Installez Chrome ou Edge, ou renseignez CHROME_PATH.');
  const profile = await mkdtemp(join(tmpdir(), 'liste-courses-navigateur-'));
  const child = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  const exited = once(child, 'exit').catch(() => {});
  let socket;

  async function close() {
    socket?.close();
    if (child.exitCode === null && child.pid) {
      // Sous Windows, le navigateur compte plusieurs processus : toute l'arborescence doit s'arrêter.
      try {
        if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else child.kill('SIGKILL');
      } catch { child.kill(); }
      await Promise.race([exited, sleep(5_000, undefined, { ref: false })]);
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }

  try {
    let port;
    for (let attempt = 0; !port && attempt < 150; attempt++) {
      await sleep(100);
      port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
    }
    if (!port) throw new Error('Le navigateur ne s’est pas lancé.');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find(({ type }) => type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('Connexion au navigateur impossible.')), { once: true });
    });

    let lastId = 0;
    const pending = new Map();
    let loaded;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === 'Page.loadEventFired') loaded?.();
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message)); else call.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++lastId, { resolve, reject });
      socket.send(JSON.stringify({ id: lastId, method, params }));
    });
    const afterLoad = async (method, params) => {
      const done = new Promise((resolve) => { loaded = resolve; });
      await send(method, params);
      await Promise.race([done, sleep(15_000, undefined, { ref: false }).then(() => { throw new Error('La page n’a pas fini de charger.'); })]);
    };

    await send('Page.enable');
    await afterLoad('Page.navigate', { url });
    return {
      async evaluate(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      },
      reload: () => afterLoad('Page.reload'),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

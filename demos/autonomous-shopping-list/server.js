import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

// Liste fermée : aucun autre fichier du projet n'est servi.
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/store.js', ['store.js', 'text/javascript; charset=utf-8']],
]);

export function createAppServer() {
  return createServer(async (request, response) => {
    const sendText = (status, text, headers = {}) => {
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      response.end(text);
    };

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendText(405, 'Méthode non autorisée', { Allow: 'GET, HEAD' });
      return;
    }

    const file = FILES.get(request.url.split('?')[0]);
    if (!file) {
      sendText(404, 'Page introuvable');
      return;
    }

    try {
      const [name, contentType] = file;
      const content = await readFile(new URL(`./public/${name}`, import.meta.url));
      response.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:",
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(content);
    } catch (error) {
      console.error(error);
      sendText(500, 'Erreur interne');
    }
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createAppServer } from '../server.js';

test('sert les fichiers du site et rien d’autre', async (t) => {
  const server = createAppServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const [path, type] of [
    ['/', 'text/html'],
    ['/styles.css', 'text/css'],
    ['/app.js', 'text/javascript'],
    ['/store.js', 'text/javascript'],
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get('content-type').startsWith(type), path);
    assert.ok((await response.text()).length > 0, path);
  }

  const hidden = await fetch(`${base}/package.json`);
  assert.equal(hidden.status, 404);
  await hidden.text();

  const post = await fetch(base, { method: 'POST' });
  assert.equal(post.status, 405);
  await post.text();
});

// À placer dans le dossier test/ de la copie créée par prepare.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createAppServer } from '../server.js';
import { openPage } from './support/browser.js';

test('un article ajouté reste visible après le rechargement de la page', async (t) => {
  const server = createAppServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const page = await openPage(`http://127.0.0.1:${server.address().port}/`);
  t.after(() => page.close());
  const names = () => page.evaluate(`[...document.querySelectorAll('#items .name')].map((name) => name.textContent)`);

  await page.evaluate(`document.querySelector('#item-name').value = 'Pain'; document.querySelector('#add-form').requestSubmit()`);
  assert.deepEqual(await names(), ['Pain'], 'l’article devrait s’afficher dès son ajout');

  await page.reload();
  assert.deepEqual(await names(), ['Pain'], 'l’article a disparu après le rechargement');
});

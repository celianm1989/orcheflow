import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY,
  addItem,
  loadItems,
  removeItem,
  saveItems,
  toggleItem,
} from '../public/store.js';

function createStorage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test('ajoute un article non acheté en nettoyant son nom', () => {
  assert.deepEqual(addItem([], '  Pain  ', 'a'), [{ id: 'a', name: 'Pain', bought: false }]);
});

test('génère des identifiants distincts pour deux articles de même nom', () => {
  const items = addItem(addItem([], 'Pain'), 'Pain');
  assert.equal(items.length, 2);
  assert.notEqual(items[0].id, items[1].id);
});

test('ignore un nom vide', () => {
  assert.deepEqual(addItem([], '   '), []);
});

test('bascule le statut dans les deux sens sans toucher aux autres articles', () => {
  const initial = addItem(addItem([], 'Pain', 'a'), 'Lait', 'b');
  const bought = toggleItem(initial, 'a');
  assert.deepEqual(bought.map((item) => item.bought), [true, false]);
  assert.deepEqual(toggleItem(bought, 'a'), initial);
});

test('supprime uniquement l’article demandé', () => {
  const items = addItem(addItem([], 'Pain', 'a'), 'Lait', 'b');
  assert.deepEqual(removeItem(items, 'a'), [{ id: 'b', name: 'Lait', bought: false }]);
});

test('restaure les articles, leur statut et les suppressions depuis le stockage', () => {
  const storage = createStorage();
  let items = addItem(addItem(addItem([], 'Pain', 'a'), 'Lait', 'b'), 'Riz', 'c');
  assert.equal(saveItems(storage, items), true);
  items = removeItem(toggleItem(items, 'b'), 'a');
  assert.equal(saveItems(storage, items), true);

  assert.deepEqual(loadItems(storage), [
    { id: 'b', name: 'Lait', bought: true },
    { id: 'c', name: 'Riz', bought: false },
  ]);
});

test('tolère un stockage vide, corrompu ou partiellement invalide', () => {
  const storage = createStorage();
  assert.deepEqual(loadItems(storage), []);

  for (const value of ['{invalide', '{}', 'null']) {
    storage.setItem(STORAGE_KEY, value);
    assert.deepEqual(loadItems(storage), []);
  }

  const valid = { id: 'a', name: 'Pain', bought: true };
  storage.setItem(STORAGE_KEY, JSON.stringify([null, { id: 'b' }, valid]));
  assert.deepEqual(loadItems(storage), [valid]);
});

test('signale un stockage indisponible sans interrompre l’application', () => {
  assert.deepEqual(loadItems(null), []);
  assert.equal(saveItems(null, []), false);
});

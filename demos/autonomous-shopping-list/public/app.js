import { STORAGE_KEY, addItem, loadItems, removeItem, saveItems, toggleItem } from './store.js';

const form = document.querySelector('#add-form');
const input = document.querySelector('#item-name');
const list = document.querySelector('#items');
const emptyMessage = document.querySelector('#empty');
const statusMessage = document.querySelector('#status');
const errorMessage = document.querySelector('#error');

// L'accès à localStorage peut lui-même échouer si le navigateur le bloque.
function getStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const storage = getStorage();
let items = loadItems(storage);

function createRow(item) {
  const row = document.createElement('li');
  row.className = item.bought ? 'item bought' : 'item';

  const label = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = item.bought;
  checkbox.setAttribute('aria-label', item.bought
    ? `Marquer ${item.name} comme non acheté`
    : `Marquer ${item.name} comme acheté`);
  checkbox.addEventListener('change', () => {
    const index = items.findIndex(({ id }) => id === item.id);
    update(
      toggleItem(items, item.id),
      `${item.name} : ${item.bought ? 'non acheté' : 'acheté'}.`,
    );
    list.children[index]?.querySelector('input').focus();
  });

  const text = document.createElement('span');
  text.className = 'text';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = item.name;
  const state = document.createElement('span');
  state.className = 'state';
  state.textContent = item.bought ? 'Acheté' : 'Non acheté';
  text.append(name, state);
  label.append(checkbox, text);

  const removeButton = document.createElement('button');
  removeButton.type = 'button';
  removeButton.className = 'remove';
  removeButton.textContent = 'Supprimer';
  removeButton.setAttribute('aria-label', `Supprimer ${item.name}`);
  // Le focus passe au bouton voisin après suppression : sans ce garde-fou,
  // maintenir Entrée supprimerait les articles en chaîne.
  removeButton.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  });
  removeButton.addEventListener('click', () => {
    const index = items.findIndex(({ id }) => id === item.id);
    update(removeItem(items, item.id), `${item.name} supprimé.`);
    // Le bouton activé a disparu : garder le focus à proximité.
    const neighbour = list.children[Math.min(index, items.length - 1)];
    (neighbour?.querySelector('button') ?? input).focus();
  });

  row.append(label, removeButton);
  return row;
}

function render() {
  list.replaceChildren(...items.map(createRow));
  emptyMessage.hidden = items.length > 0;
}

function update(nextItems, message) {
  items = nextItems;
  errorMessage.textContent = saveItems(storage, items)
    ? ''
    : 'Enregistrement impossible : la liste sera perdue au rechargement.';
  statusMessage.textContent = message;
  render();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = input.value.trim();
  if (!name) {
    errorMessage.textContent = 'Saisissez le nom d’un article.';
  } else {
    update(addItem(items, name), `${name} ajouté.`);
    input.value = '';
  }
  input.focus();
});

// Garde les onglets ouverts à la même adresse synchronisés (key null = clear()).
window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY || event.key === null) {
    items = loadItems(storage);
    render();
  }
});

render();

export const STORAGE_KEY = 'liste-courses:v1';

function isItem(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.bought === 'boolean'
  );
}

/** Ajoute un article non acheté. Un nom vide laisse la liste inchangée. */
export function addItem(items, name, id = crypto.randomUUID()) {
  const trimmed = name.trim();
  return trimmed ? [...items, { id, name: trimmed, bought: false }] : items;
}

export function toggleItem(items, id) {
  return items.map((item) => (item.id === id ? { ...item, bought: !item.bought } : item));
}

export function removeItem(items, id) {
  return items.filter((item) => item.id !== id);
}

/** Restaure la liste ; des données absentes ou illisibles donnent une liste vide. */
export function loadItems(storage) {
  try {
    const data = JSON.parse(storage.getItem(STORAGE_KEY));
    return Array.isArray(data) ? data.filter(isItem) : [];
  } catch {
    return [];
  }
}

/** Renvoie false si le navigateur refuse l'enregistrement. */
export function saveItems(storage, items) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

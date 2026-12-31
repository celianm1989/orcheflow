export const CONVERSATION_STORAGE_KEY = "orcheflow.conversations.v1";

export function titleFromMessage(message) {
  const clean = String(message ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "Nouvelle conversation";
  return clean.length > 58 ? `${clean.slice(0, 57).trimEnd()}…` : clean;
}

export function loadConversations(storage) {
  try {
    const raw = storage.getItem(CONVERSATION_STORAGE_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (data?.version !== 1 || !Array.isArray(data.conversations)) return [];
    return data.conversations.filter((item) => item && typeof item.id === "string" &&
      typeof item.title === "string" && typeof item.createdAt === "string" &&
      typeof item.updatedAt === "string" && Array.isArray(item.turns) &&
      item.project && typeof item.project.root === "string" && typeof item.project.name === "string");
  } catch { return []; }
}

export function saveConversations(storage, conversations) {
  try {
    const saved = conversations.map((conversation) => ({
      ...conversation,
      turns: conversation.turns.map(({ filesBefore: _filesBefore, ...turn }) => turn),
    }));
    storage.setItem(CONVERSATION_STORAGE_KEY, JSON.stringify({ version: 1, conversations: saved }));
    return true;
  } catch { return false; }
}

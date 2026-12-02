/**
 * Browser-side persistence (localStorage). Every access is wrapped in try/catch
 * because storage can be blocked or full; the app keeps working in memory.
 */
const CHATS_KEY = 'sky.chats.v1';
const SETTINGS_KEY = 'sky.settings.v1';
const TOKEN_KEY = 'sky.token';

export const DEFAULT_SETTINGS = {
  provider: '',
  models: {}, // providerId -> model name
  temperature: null, // null = provider default
  systemPrompt: '',
  tools: {}, // groupId -> false when the user switched it off (default: on when available)
  builder: false, // Builder mode: build complete projects as files
  theme: 'auto',
  lang: 'ar',
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const loadSettings = () => ({ ...DEFAULT_SETTINGS, ...readJson(SETTINGS_KEY, {}) });
export const saveSettings = (s) => writeJson(SETTINGS_KEY, s);

export function loadChats() {
  const list = readJson(CHATS_KEY, []);
  return Array.isArray(list) ? list : [];
}
export const saveChats = (chats) => writeJson(CHATS_KEY, chats);

export const getToken = () => {
  try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
};
export const setToken = (v) => {
  try { v ? sessionStorage.setItem(TOKEN_KEY, v) : sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
};

export const uid = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

export function newChat() {
  const now = Date.now();
  return { id: uid(), title: '', createdAt: now, updatedAt: now, provider: '', model: '', messages: [] };
}

export function titleFrom(text) {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ');
  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

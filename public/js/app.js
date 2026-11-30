import { renderMarkdown } from './markdown.js';
import { LANGS, dirOf, getLang, setLang, t } from './i18n.js';
import { icons } from './icons.js';
import {
  getToken, loadChats, loadSettings, newChat, saveChats, saveSettings, setToken, titleFrom,
} from './store.js';

/* ------------------------------------------------------------------ helpers */
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}

const iconBtn = (name, label, onclick, cls = '') =>
  h('button', { type: 'button', class: `icon-btn ${cls}`.trim(), 'aria-label': label, title: label, html: icons[name], onclick });

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // CSSOM (not a style attribute) so it also works under the strict CSP.
    const ta = h('textarea', { readonly: true });
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    return ok;
  }
}

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* -------------------------------------------------------------------- state */
const state = {
  settings: loadSettings(),
  chats: loadChats(),
  currentId: null,
  providers: [],
  authRequired: false,
  unauthorized: false,
  offline: false,
  streaming: false,
  controller: null,
  search: '',
};
setLang(state.settings.lang);

const currentChat = () => state.chats.find((c) => c.id === state.currentId) || null;

let saveTimer;
function persist(immediate = false) {
  clearTimeout(saveTimer);
  if (immediate) { saveChats(state.chats); return; }
  saveTimer = setTimeout(() => saveChats(state.chats), 400);
}
const persistSettings = () => saveSettings(state.settings);

function resolveProvider() {
  const list = state.providers;
  return (
    list.find((p) => p.id === state.settings.provider) ||
    list.find((p) => p.configured && !p.local) ||
    list.find((p) => p.id === 'demo') ||
    list[0] ||
    null
  );
}
const resolveModel = (p) => (state.settings.models[p.id] || '').trim() || p.defaultModel;

/* ------------------------------------------------------------ i18n / theme */
function applyTheme() {
  const theme = state.settings.theme;
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

function applyLang() {
  const lang = getLang();
  document.documentElement.lang = lang;
  document.documentElement.dir = dirOf(lang);
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
  for (const el of document.querySelectorAll('[data-i18n-label]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nLabel));
    el.title = t(el.dataset.i18nLabel);
  }
  $('#newChat').replaceChildren(h('span', { html: icons.plus }), t('newChat'));
  $('#openSettings').replaceChildren(h('span', { html: icons.settings }), t('settings'));
  $('#menuBtn').innerHTML = icons.menu;
  $('#closeSidebar').innerHTML = icons.close;
  $('#sendBtn').innerHTML = state.streaming ? icons.stop : icons.send;
  $('#sendBtn').setAttribute('aria-label', state.streaming ? t('stop') : t('send'));
}

/* --------------------------------------------------------------------- API */
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(path, { ...options, headers });
}

async function loadProviders() {
  state.offline = false;
  state.unauthorized = false;
  try {
    const health = await (await fetch('/api/health')).json();
    state.authRequired = Boolean(health.authRequired);
    const res = await api('/api/providers');
    if (res.status === 401) {
      state.unauthorized = true;
      state.providers = [];
    } else {
      state.providers = (await res.json()).providers || [];
    }
  } catch {
    state.offline = true;
    state.providers = [];
  }
  renderTopbar();
  renderBanner();
}

/* ----------------------------------------------------------------- sidebar */
function renderSidebar() {
  const list = $('#chatList');
  const q = state.search.trim().toLowerCase();
  const chats = [...state.chats]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((c) => !q || (c.title || '').toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q)));

  if (!chats.length) {
    list.replaceChildren(h('div', { class: 'list-empty' }, q ? t('noResults') : t('noChats')));
    return;
  }
  list.replaceChildren(
    ...chats.map((c) =>
      h(
        'div',
        { class: `chat-item${c.id === state.currentId ? ' active' : ''}` },
        h('button', { type: 'button', class: 'chat-open', dir: 'auto', onclick: () => openChat(c.id) }, c.title || t('untitled')),
        h(
          'div',
          { class: 'chat-actions' },
          iconBtn('edit', t('rename'), () => renameChat(c.id)),
          iconBtn('download', t('exportMd'), () => exportChat(c.id)),
          iconBtn('trash', t('delete'), () => deleteChat(c.id)),
        ),
      ),
    ),
  );
}

function renameChat(id) {
  const chat = state.chats.find((c) => c.id === id);
  if (!chat) return;
  const name = prompt(t('renamePrompt'), chat.title || '');
  if (name == null) return;
  chat.title = name.trim().slice(0, 80) || chat.title;
  persist(true);
  renderSidebar();
  renderTopbar();
}

function deleteChat(id) {
  if (!confirm(t('confirmDelete'))) return;
  if (state.streaming && state.currentId === id) stopStreaming();
  state.chats = state.chats.filter((c) => c.id !== id);
  if (state.currentId === id) state.currentId = null;
  persist(true);
  renderAll();
}

function chatToMarkdown(chat) {
  const lines = [`# ${chat.title || t('untitled')}`, ''];
  for (const m of chat.messages) {
    if (m.error || !m.content) continue;
    lines.push(`**${m.role === 'user' ? t('you') : 'Sky'}:**`, '', m.content, '');
  }
  return lines.join('\n');
}

function exportChat(id) {
  const chat = state.chats.find((c) => c.id === id);
  if (!chat) return;
  const safe = (chat.title || 'sky-chat').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40) || 'sky-chat';
  download(`${safe}.md`, chatToMarkdown(chat), 'text/markdown');
}

function openChat(id) {
  state.currentId = id;
  if (location.hash) history.replaceState(null, '', location.pathname);
  showView('chat');
  closeSidebar();
  renderAll();
  scrollToBottom(true);
}

function startNewChat() {
  if (state.streaming) stopStreaming();
  state.currentId = null;
  showView('chat');
  closeSidebar();
  renderAll();
  $('#input').focus();
}

const openSidebar = () => document.body.classList.add('sidebar-open');
const closeSidebar = () => document.body.classList.remove('sidebar-open');

/* ----------------------------------------------------------------- top bar */
function renderTopbar() {
  const chat = currentChat();
  $('#chatTitle').textContent = chat?.title || 'Sky';
  const p = resolveProvider();
  const pill = $('#modelPill');
  if (!p) { pill.hidden = true; return; }
  pill.hidden = false;
  pill.textContent = p.id === 'demo' ? t('demoBadge') : `${p.name} · ${resolveModel(p)}`;
}

function renderBanner() {
  const el = $('#banner');
  let msg = '';
  if (state.offline) msg = t('offline');
  else if (state.unauthorized) msg = t('tokenNeeded');
  else {
    const p = resolveProvider();
    if (p && !p.configured) msg = t('notConfiguredWarn');
  }
  el.hidden = !msg;
  el.textContent = msg;
}

/* ---------------------------------------------------------------- messages */
function messageNode(chat, m, index) {
  if (m.role === 'user') {
    return h('div', { class: 'msg user' }, h('div', { class: 'bubble', dir: 'auto' }, m.content));
  }
  const isLast = index === chat.messages.length - 1;
  const body = h('div', { class: 'md', dir: 'auto' });
  fillAssistantBody(body, m);
  const main = h('div', { class: 'msg-main' }, body);

  if (m.error) main.append(h('div', { class: 'msg-error', role: 'alert' }, `${t('errorPrefix')}: ${m.error}`));
  if (m.stopped) main.append(h('div', { class: 'msg-note' }, t('stopped')));

  if (!m.pending) {
    const actions = h('div', { class: 'msg-actions' });
    if (m.content) {
      actions.append(iconBtn('copy', t('copy'), async (e) => {
        if (await copyText(m.content)) toast(t('copied'));
        e.currentTarget.blur();
      }));
    }
    if (isLast && !state.streaming) actions.append(iconBtn('refresh', t('regenerate'), regenerate));
    if (actions.children.length) main.append(actions);
  }
  return h('div', { class: 'msg assistant', 'data-id': m.id }, h('img', { class: 'avatar', src: '/assets/sky.png', alt: '', width: 30, height: 30 }), main);
}

function fillAssistantBody(body, m) {
  if (m.content) {
    body.innerHTML = renderMarkdown(m.content);
    for (const btn of body.querySelectorAll('[data-copy-code]')) btn.textContent = t('copy');
  } else if (m.pending) body.innerHTML = '<div class="dots" aria-label="…"><span></span><span></span><span></span></div>';
  else body.textContent = '';
}

function renderThread() {
  const thread = $('#thread');
  const chat = currentChat();
  if (!chat || !chat.messages.length) {
    const suggestions = ['s1', 's2', 's3', 's4'].map((k) =>
      h('button', { type: 'button', class: 'suggestion', dir: 'auto', onclick: () => sendMessage(t(k)) }, t(k)),
    );
    thread.replaceChildren(
      h(
        'div',
        { class: 'empty' },
        h('img', { class: 'empty-logo', src: '/assets/sky.png', alt: 'Sky', width: 84, height: 84 }),
        h('h2', {}, t('emptyTitle')),
        h('p', {}, t('emptySub')),
        h('div', { class: 'suggestions' }, suggestions),
      ),
    );
    return;
  }
  thread.replaceChildren(...chat.messages.map((m, i) => messageNode(chat, m, i)));
}

function nearBottom() {
  const v = $('#chatView');
  return v.scrollHeight - v.scrollTop - v.clientHeight < 90;
}
function scrollToBottom(force = false) {
  const v = $('#chatView');
  if (force || nearBottom()) v.scrollTo({ top: v.scrollHeight, behavior: 'auto' });
}

/* --------------------------------------------------------------- streaming */
function setStreaming(on) {
  state.streaming = on;
  const btn = $('#sendBtn');
  btn.innerHTML = on ? icons.stop : icons.send;
  btn.setAttribute('aria-label', on ? t('stop') : t('send'));
  btn.title = on ? t('stop') : t('send');
  updateSendState();
}

function updateSendState() {
  $('#sendBtn').disabled = !state.streaming && !$('#input').value.trim();
}

function stopStreaming() {
  state.controller?.abort();
}

async function sendMessage(text) {
  text = text.trim();
  if (!text || state.streaming) return;

  let chat = currentChat();
  if (!chat) {
    chat = newChat();
    state.chats.unshift(chat);
    state.currentId = chat.id;
  }
  chat.messages.push({ id: crypto.randomUUID?.() || String(Date.now()), role: 'user', content: text, ts: Date.now() });
  if (!chat.title) chat.title = titleFrom(text);
  chat.updatedAt = Date.now();

  $('#input').value = '';
  autosize();
  await generate(chat);
}

function regenerate() {
  const chat = currentChat();
  if (!chat || state.streaming) return;
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') chat.messages.pop();
  if (chat.messages.length) generate(chat);
}

async function generate(chat) {
  const provider = resolveProvider();
  const reply = { id: crypto.randomUUID?.() || String(Date.now() + 1), role: 'assistant', content: '', pending: true, ts: Date.now() };

  const finish = () => {
    delete reply.pending;
    chat.updatedAt = Date.now();
    persist(true);
    setStreaming(false);
    state.controller = null;
    renderAll();
  };

  const history = chat.messages
    .filter((m) => !m.error && m.content)
    .slice(-40)
    .map((m) => ({ role: m.role, content: m.content }));

  chat.messages.push(reply);
  setStreaming(true);
  persist(true);
  renderAll();
  scrollToBottom(true);

  if (!provider || !provider.configured) {
    reply.error = !provider ? t('offline') : t('notConfiguredWarn');
    return finish();
  }

  chat.provider = provider.id;
  chat.model = resolveModel(provider);
  state.controller = new AbortController();

  const bodyEl = () => $(`.msg[data-id="${reply.id}"] .md`);
  let frame = 0;
  const paint = () => {
    frame = 0;
    const el = bodyEl();
    if (el) {
      const stick = nearBottom();
      fillAssistantBody(el, reply);
      if (stick) scrollToBottom(true);
    }
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };

  try {
    const temperature = state.settings.temperature;
    const res = await api('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: state.controller.signal,
      body: JSON.stringify({
        provider: provider.id,
        model: chat.model,
        system: state.settings.systemPrompt || undefined,
        temperature: typeof temperature === 'number' ? temperature : undefined,
        messages: history,
      }),
    });

    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch { /* keep default */ }
      if (res.status === 401) { state.unauthorized = true; renderBanner(); msg = t('tokenNeeded'); }
      throw new Error(msg);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let evt;
          try { evt = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (evt.delta) { reply.content += evt.delta; reply.pending = false; schedule(); }
          if (evt.error) throw new Error(evt.error);
          if (evt.done) finished = true;
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError' || state.controller?.signal.aborted) {
      reply.stopped = true;
    } else {
      reply.error = err?.message || String(err);
    }
  }

  if (frame) cancelAnimationFrame(frame);
  if (!reply.content && reply.stopped) chat.messages.pop(); // nothing was produced
  finish();
}

/* ---------------------------------------------------------------- composer */
function autosize() {
  const ta = $('#input');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  updateSendState();
}

/* ---------------------------------------------------------------- settings */
function showView(view) {
  const settings = view === 'settings';
  $('#settingsView').hidden = !settings;
  $('#chatView').hidden = settings;
  $('#composer').hidden = settings;
  $('.topbar').hidden = settings;
  if (settings) renderSettings();
}

function openSettings() {
  closeSidebar();
  location.hash = '#/settings';
}
function closeSettings() {
  history.pushState(null, '', location.pathname);
  showView('chat');
}

function field(label, hint, control) {
  const target = control.id ? control : control.querySelector('input,select,textarea');
  return h('div', { class: 'row' }, h('label', { for: target?.id }, label), control, hint ? h('p', { class: 'hint' }, hint) : null);
}

function renderSettings() {
  const s = state.settings;
  const root = $('#settingsView');
  const active = resolveProvider();

  const providerSelect = h(
    'select',
    { class: 'field', id: 'setProvider' },
    state.providers.map((p) =>
      h('option', { value: p.id, selected: active && p.id === active.id }, `${p.name} — ${p.configured ? (p.local && p.id !== 'demo' ? t('localProvider') : t('configured')) : t('notConfigured')}`),
    ),
  );

  const modelList = h('datalist', { id: 'modelList' });
  const modelInput = h('input', { class: 'field', id: 'setModel', list: 'modelList', autocomplete: 'off', spellcheck: 'false' });
  const syncModelInput = () => {
    const p = state.providers.find((x) => x.id === providerSelect.value);
    modelInput.value = p ? state.settings.models[p.id] || '' : '';
    modelInput.placeholder = p?.defaultModel || '';
    modelList.replaceChildren();
  };
  syncModelInput();

  const loadModels = async () => {
    const id = providerSelect.value;
    try {
      const res = await api(`/api/models?provider=${encodeURIComponent(id)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      modelList.replaceChildren(...json.models.map((m) => h('option', { value: m })));
      toast(`${t('modelsLoaded')} (${json.models.length})`);
    } catch (err) {
      toast(err.message);
    }
  };

  providerSelect.addEventListener('change', () => {
    state.settings.provider = providerSelect.value;
    persistSettings();
    syncModelInput();
    renderTopbar();
    renderBanner();
    toast(t('saved'));
  });
  modelInput.addEventListener('change', () => {
    state.settings.models[providerSelect.value] = modelInput.value.trim();
    persistSettings();
    renderTopbar();
    toast(t('saved'));
  });

  const temp = h('input', { class: 'field', id: 'setTemp', type: 'number', min: 0, max: 2, step: 0.1, placeholder: 'auto', inputmode: 'decimal' });
  temp.value = typeof s.temperature === 'number' ? String(s.temperature) : '';
  temp.addEventListener('change', () => {
    const v = temp.value.trim();
    const n = Number(v);
    state.settings.temperature = v === '' || Number.isNaN(n) ? null : Math.min(2, Math.max(0, n));
    temp.value = state.settings.temperature == null ? '' : String(state.settings.temperature);
    persistSettings();
    toast(t('saved'));
  });

  const system = h('textarea', { class: 'field', id: 'setSystem', maxlength: 8000, dir: 'auto' });
  system.value = s.systemPrompt;
  system.addEventListener('change', () => {
    state.settings.systemPrompt = system.value;
    persistSettings();
    toast(t('saved'));
  });

  const themeSel = h(
    'select', { class: 'field', id: 'setTheme' },
    ['auto', 'light', 'dark'].map((v) => h('option', { value: v, selected: s.theme === v }, t(`theme${v[0].toUpperCase()}${v.slice(1)}`))),
  );
  themeSel.addEventListener('change', () => {
    state.settings.theme = themeSel.value;
    persistSettings();
    applyTheme();
  });

  const langSel = h(
    'select', { class: 'field', id: 'setLang' },
    Object.entries(LANGS).map(([code, name]) => h('option', { value: code, selected: getLang() === code }, name)),
  );
  langSel.addEventListener('change', () => {
    state.settings.lang = langSel.value;
    persistSettings();
    setLang(langSel.value);
    applyLang();
    renderAll();
    renderSettings();
  });

  const cards = [
    h(
      'div', { class: 'card' },
      h('h3', {}, t('provider')),
      field(t('provider'), t('providerHint'), providerSelect),
      field(t('model'), t('modelHint'), h('div', { class: 'inline' }, modelInput, h('button', { type: 'button', class: 'btn', onclick: loadModels }, t('loadModels')), modelList)),
      field(t('temperature'), t('temperatureHint'), temp),
      field(t('systemPrompt'), t('systemPromptHint'), system),
    ),
  ];

  if (state.authRequired) {
    const tokenInput = h('input', { class: 'field', id: 'setToken', type: 'password', autocomplete: 'off', placeholder: t('tokenPlaceholder') });
    tokenInput.value = getToken();
    tokenInput.addEventListener('change', async () => {
      setToken(tokenInput.value.trim());
      await loadProviders();
      renderSettings();
      toast(t('saved'));
    });
    cards.push(h('div', { class: 'card' }, h('h3', {}, t('access')), field(t('access'), t('accessHint'), tokenInput)));
  }

  cards.push(
    h(
      'div', { class: 'card' },
      h('h3', {}, t('appearance')),
      field(t('theme'), '', themeSel),
      field(t('language'), '', langSel),
    ),
    h(
      'div', { class: 'card' },
      h('h3', {}, t('status')),
      h(
        'table', { class: 'status-table' },
        h('thead', {}, h('tr', {}, h('th', {}, t('provider')), h('th', {}, ''), h('th', {}, t('envNeeded')))),
        h(
          'tbody', {},
          state.providers.filter((p) => p.id !== 'demo').map((p) =>
            h(
              'tr', {},
              h('td', {}, p.name),
              h('td', {}, h('span', { class: `badge ${p.configured ? 'ok' : 'off'}` }, p.configured ? (p.local ? t('localProvider') : t('configured')) : t('notConfigured'))),
              h('td', {}, p.envVars.map((v, i) => [i ? ' ' : '', h('code', {}, v)])),
            ),
          ),
        ),
      ),
    ),
    h(
      'div', { class: 'card' },
      h('h3', {}, t('data')),
      h('p', { class: 'hint' }, t('dataHint')),
      h(
        'div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn', onclick: () => download('sky-chats.json', JSON.stringify(state.chats, null, 2), 'application/json') }, t('exportAll')),
        h('button', {
          type: 'button', class: 'btn danger',
          onclick: () => {
            if (!confirm(t('confirmClearAll'))) return;
            if (state.streaming) stopStreaming();
            state.chats = [];
            state.currentId = null;
            persist(true);
            renderAll();
          },
        }, t('clearAll')),
      ),
      h('p', { class: 'hint' }, t('about')),
    ),
  );

  root.replaceChildren(
    h(
      'div', { class: 'settings-inner' },
      h('div', { class: 'settings-head' }, iconBtn('back', t('back'), closeSettings), h('h2', {}, t('settings'))),
      ...cards,
    ),
  );
}

/* -------------------------------------------------------------------- init */
function renderAll() {
  renderSidebar();
  renderTopbar();
  renderThread();
  renderBanner();
}

function route() {
  showView(location.hash === '#/settings' ? 'settings' : 'chat');
}

function bind() {
  $('#newChat').addEventListener('click', startNewChat);
  $('#openSettings').addEventListener('click', openSettings);
  $('#menuBtn').addEventListener('click', openSidebar);
  $('#closeSidebar').addEventListener('click', closeSidebar);
  $('#scrim').addEventListener('click', closeSidebar);
  $('#search').addEventListener('input', (e) => { state.search = e.target.value; renderSidebar(); });

  const input = $('#input');
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!state.streaming) sendMessage(input.value);
    }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.streaming) stopStreaming();
    else sendMessage(input.value);
  });

  // Copy buttons inside rendered code blocks (event delegation).
  $('#thread').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy-code]');
    if (!btn) return;
    const code = btn.closest('.code-block')?.querySelector('code')?.textContent || '';
    if (await copyText(code)) {
      btn.textContent = t('copied');
      setTimeout(() => { btn.textContent = t('copy'); }, 1500);
    }
  });

  window.addEventListener('hashchange', route);
  window.addEventListener('popstate', route);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSidebar();
      if (location.hash === '#/settings') closeSettings();
    }
  });
}

async function init() {
  applyTheme();
  applyLang();
  bind();
  renderAll();
  route();
  await loadProviders();
  // Translate the code-block copy label (rendered markdown is English by default).
  renderAll();
  updateSendState();
  if (location.hash === '#/settings') renderSettings();
}

init();

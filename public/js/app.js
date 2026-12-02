import { renderMarkdown } from './markdown.js';
import { LANGS, dirOf, getLang, setLang, t } from './i18n.js';
import { icons } from './icons.js';
import { $, h } from './dom.js';
import { MAX_ATTACHMENTS, formatSize, persistable, prepareFile } from './attachments.js';
import { toolNode } from './steps.js';
import {
  getToken, loadChats, loadSettings, newChat, saveChats, saveSettings, setToken, titleFrom,
} from './store.js';

/* ------------------------------------------------------------------ helpers */
const iconBtn = (name, label, onclick, cls = '') =>
  h('button', { type: 'button', class: `icon-btn ${cls}`.trim(), 'aria-label': label, title: label, html: icons[name], onclick });

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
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

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const download = (filename, text, type) => downloadBlob(filename, new Blob([text], { type }));

const uuid = () => crypto.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/* -------------------------------------------------------------------- state */
const state = {
  settings: loadSettings(),
  chats: loadChats(),
  currentId: null,
  providers: [],
  capabilities: [], // tool groups offered by the server
  authRequired: false,
  unauthorized: false,
  offline: false,
  streaming: false,
  controller: null,
  search: '',
  pending: [], // attachments waiting to be sent
  installPrompt: null,
};
const attachData = new Map(); // messageId -> full attachments (base64) kept for this session only
const openTools = new Set(); // tool step ids the user expanded
setLang(state.settings.lang);

const currentChat = () => state.chats.find((c) => c.id === state.currentId) || null;

let saveTimer;
let storageWarned = false;
function persist(immediate = false) {
  const write = () => {
    if (!saveChats(state.chats) && !storageWarned) {
      storageWarned = true;
      toast(t('storageFull'));
    }
  };
  clearTimeout(saveTimer);
  if (immediate) write();
  else saveTimer = setTimeout(write, 400);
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

const GROUP_LABEL = { web_search: 'tool_web_search', web_read: 'tool_web_read', code: 'tool_code', files: 'tool_files', time: 'tool_time' };

/** Tool groups that will be sent with the next request. */
function activeGroups() {
  const p = resolveProvider();
  if (!p?.tools) return [];
  return state.capabilities.filter((c) => c.available && state.settings.tools[c.id] !== false).map((c) => c.id);
}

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
  $('#attachBtn').innerHTML = icons.attach;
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

function showUnlock(show) {
  $('#unlock').hidden = !show;
  if (show) setTimeout(() => $('#unlockInput').focus(), 50);
}

async function loadProviders() {
  state.offline = false;
  state.unauthorized = false;
  try {
    const health = await (await fetch('/api/health')).json();
    state.authRequired = Boolean(health.authRequired);
    const [res, caps] = await Promise.all([api('/api/providers'), api('/api/capabilities')]);
    if (res.status === 401) {
      state.unauthorized = true;
      state.providers = [];
      state.capabilities = [];
    } else {
      state.providers = (await res.json()).providers || [];
      state.capabilities = caps.ok ? (await caps.json()).tools || [] : [];
    }
  } catch {
    state.offline = true;
    state.providers = [];
    state.capabilities = [];
  }
  showUnlock(state.unauthorized);
  renderTopbar();
  renderBanner();
  renderComposerHint();
}

/* ----------------------------------------------------------------- sidebar */
function renderSidebar() {
  const list = $('#chatList');
  const q = state.search.trim().toLowerCase();
  const chats = [...state.chats]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((c) => !q || (c.title || '').toLowerCase().includes(q) || c.messages.some((m) => (m.content || '').toLowerCase().includes(q)));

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
    if (m.error || (!m.content && !m.attachments?.length)) continue;
    lines.push(`**${m.role === 'user' ? t('you') : 'Sky'}:**`, '');
    if (m.attachments?.length) lines.push(m.attachments.map((a) => `- 📎 ${a.name}`).join('\n'), '');
    if (m.content) lines.push(m.content, '');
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

// Turn the most common provider errors into a clear next step.
function friendlyError(msg) {
  const s = String(msg || '');
  if (/credit balance is too low|insufficient[_ ]quota|exceeded your current quota/i.test(s)) return `${t('errCredit')} (${s})`;
  if (/invalid x-api-key|incorrect api key|invalid api key|authentication_error/i.test(s)) return `${t('errKey')} (${s})`;
  return s;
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

function renderComposerHint() {
  const el = $('#composerHint');
  const groups = activeGroups();
  const canBuild = Boolean(resolveProvider()?.tools);
  if (!groups.length && !canBuild) { el.hidden = true; return; }
  el.hidden = false;
  const parts = [];
  if (canBuild) {
    const on = state.settings.builder === true;
    parts.push(h('button', {
      type: 'button', class: 'chip-btn', 'aria-pressed': String(on), title: t('builderHint'),
      onclick: () => { state.settings.builder = !on; persistSettings(); renderComposerHint(); },
    }, h('span', { html: icons.build }), t('builder')), ' ');
  }
  if (groups.length) {
    parts.push(`${t('agentHint')}: ${groups.map((g) => t(GROUP_LABEL[g])).join(' · ')} `,
      h('button', { type: 'button', class: 'link-btn', onclick: openSettings }, t('change')));
  }
  el.replaceChildren(...parts);
}

/* ---------------------------------------------------------------- messages */
function attachmentChip(a) {
  if (a.kind === 'image' && a.preview) {
    return h('span', { class: 'chip chip-img', title: a.name }, h('img', { src: a.preview, alt: a.name }), h('span', {}, a.name));
  }
  return h('span', { class: 'chip', title: a.name }, h('span', { html: icons.file }), h('span', {}, a.name));
}

function messageNode(chat, m, index) {
  if (m.role === 'user') {
    const bubble = h('div', { class: 'bubble' });
    if (m.content) bubble.append(h('div', { class: 'bubble-text', dir: 'auto' }, m.content));
    if (m.attachments?.length) bubble.append(h('div', { class: 'bubble-files' }, m.attachments.map(attachmentChip)));
    return h('div', { class: 'msg user' }, bubble);
  }
  const isLast = index === chat.messages.length - 1;
  const body = h('div', { class: 'parts' });
  fillAssistantBody(body, m);
  const main = h('div', { class: 'msg-main' }, body);

  if (m.error) main.append(h('div', { class: 'msg-error', role: 'alert' }, `${t('errorPrefix')}: ${friendlyError(m.error)}`));
  if (m.stopped) main.append(h('div', { class: 'msg-note' }, t('stopped')));
  if (m.note === 'step_limit') main.append(h('div', { class: 'msg-note' }, t('stepLimit')));
  if (m.note === 'max_tokens') main.append(h('div', { class: 'msg-note' }, t('maxTokens')));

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

async function downloadWorkspaceFile(name) {
  try {
    const res = await api(`/api/files/${name.split('/').map(encodeURIComponent).join('/')}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    downloadBlob(name.split('/').pop(), await res.blob());
  } catch (err) {
    toast(err.message);
  }
}

function textPart(value) {
  const el = h('div', { class: 'md', dir: 'auto', html: renderMarkdown(value) });
  for (const btn of el.querySelectorAll('[data-copy-code]')) btn.textContent = t('copy');
  for (const btn of el.querySelectorAll('[data-preview-code]')) btn.textContent = t('preview');
  return el;
}

function fillAssistantBody(body, m) {
  const parts = m.parts?.length ? m.parts : m.content ? [{ t: 'text', v: m.content }] : [];
  if (!parts.length) {
    if (m.pending) body.innerHTML = '<div class="dots" aria-label="…"><span></span><span></span><span></span></div>';
    else body.textContent = '';
    return;
  }
  body.replaceChildren(
    ...parts.map((p) =>
      p.t === 'tool'
        ? toolNode(p, {
            open: openTools.has(p.id),
            onToggle: (id, isOpen) => (isOpen ? openTools.add(id) : openTools.delete(id)),
            onDownload: downloadWorkspaceFile,
          })
        : textPart(p.v),
    ),
  );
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
  $('#sendBtn').disabled = !state.streaming && !$('#input').value.trim() && !state.pending.length;
}

function stopStreaming() {
  state.controller?.abort();
}

/** Messages sent to the model. Image/PDF payloads are only available for this browser session. */
function buildHistory(chat) {
  return chat.messages
    .filter((m) => !m.error && (m.content || m.attachments?.length))
    .slice(-40)
    .map((m) => {
      if (m.role !== 'user' || !m.attachments?.length) return { role: m.role, content: m.content };
      const full = attachData.get(m.id);
      const attachments = [];
      let note = '';
      for (const a of m.attachments) {
        if (a.kind === 'text') attachments.push({ kind: 'text', name: a.name, text: a.text });
        else {
          const f = full?.find((x) => x.name === a.name && x.kind === a.kind);
          if (f) attachments.push({ kind: f.kind, name: f.name, mediaType: f.mediaType, data: f.data });
          else note += `\n[${t('attachGone')}: ${a.name}]`;
        }
      }
      return { role: 'user', content: `${m.content || ''}${note}`.trim(), ...(attachments.length ? { attachments } : {}) };
    });
}

async function sendMessage(text) {
  text = text.trim();
  if ((!text && !state.pending.length) || state.streaming) return;

  let chat = currentChat();
  if (!chat) {
    chat = newChat();
    state.chats.unshift(chat);
    state.currentId = chat.id;
  }
  const msg = { id: uuid(), role: 'user', content: text, ts: Date.now() };
  if (state.pending.length) {
    msg.attachments = state.pending.map(persistable);
    attachData.set(msg.id, state.pending);
  }
  chat.messages.push(msg);
  if (!chat.title) chat.title = titleFrom(text || state.pending[0]?.name || '');
  chat.updatedAt = Date.now();

  state.pending = [];
  renderAttachBar();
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

function applyEvent(reply, evt) {
  const parts = (reply.parts ||= []);
  if (evt.delta) {
    let last = parts[parts.length - 1];
    if (last?.t !== 'text') {
      if (last && reply.content) reply.content += '\n\n'; // text after a tool step starts a new paragraph
      last = { t: 'text', v: '' };
      parts.push(last);
    }
    last.v += evt.delta;
    reply.content += evt.delta;
  }
  if (evt.tool) {
    const existing = parts.find((p) => p.t === 'tool' && p.id === evt.tool.id);
    if (existing) Object.assign(existing, evt.tool);
    else parts.push({ t: 'tool', status: 'running', ...evt.tool });
  }
  if (evt.tool_result) {
    const p = parts.find((x) => x.t === 'tool' && x.id === evt.tool_result.id);
    if (p) {
      p.status = evt.tool_result.error ? 'error' : 'done';
      p.output = evt.tool_result.output;
      if (evt.tool_result.file) p.file = evt.tool_result.file;
    }
  }
  if (evt.note) reply.note = evt.note;
}

async function generate(chat) {
  const provider = resolveProvider();
  const reply = { id: uuid(), role: 'assistant', content: '', parts: [], pending: true, ts: Date.now() };

  const finish = () => {
    delete reply.pending;
    for (const p of reply.parts) if (p.t === 'tool' && p.status === 'running') p.status = 'error';
    if (!reply.parts.length) delete reply.parts;
    chat.updatedAt = Date.now();
    persist(true);
    setStreaming(false);
    state.controller = null;
    renderAll();
  };

  const history = buildHistory(chat);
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

  const bodyEl = () => $(`.msg[data-id="${reply.id}"] .parts`);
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
    const groups = activeGroups();
    const res = await api('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: state.controller.signal,
      body: JSON.stringify({
        provider: provider.id,
        model: chat.model,
        system: state.settings.systemPrompt || undefined,
        temperature: typeof temperature === 'number' ? temperature : undefined,
        tools: groups.length ? groups : undefined,
        builder: state.settings.builder === true && provider.tools ? true : undefined,
        messages: history,
      }),
    });

    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch { /* keep default */ }
      if (res.status === 401) { state.unauthorized = true; showUnlock(true); msg = t('tokenNeeded'); }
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
          if (evt.error) throw new Error(evt.error);
          if (evt.done) { finished = true; continue; }
          reply.pending = false;
          applyEvent(reply, evt);
          schedule();
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError' || state.controller?.signal.aborted) reply.stopped = true;
    else reply.error = err?.message || String(err);
  }

  if (frame) cancelAnimationFrame(frame);
  if (!reply.content && !reply.parts.length && reply.stopped) chat.messages.pop(); // nothing was produced
  finish();
}

/* ---------------------------------------------------------------- composer */
function autosize() {
  const ta = $('#input');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  updateSendState();
}

function renderAttachBar() {
  const bar = $('#attachBar');
  bar.hidden = !state.pending.length;
  bar.replaceChildren(
    ...state.pending.map((a, i) =>
      h(
        'span',
        { class: `chip${a.kind === 'image' ? ' chip-img' : ''}`, title: `${a.name} (${formatSize(a.size || 0)})` },
        a.kind === 'image' ? h('img', { src: a.preview, alt: '' }) : h('span', { html: icons.file }),
        h('span', {}, a.name),
        h('button', {
          type: 'button', class: 'chip-x', 'aria-label': t('removeAttachment'), title: t('removeAttachment'),
          html: icons.close,
          onclick: () => { state.pending.splice(i, 1); renderAttachBar(); updateSendState(); },
        }),
      ),
    ),
  );
  updateSendState();
}

async function addFiles(fileList) {
  const p = resolveProvider();
  const caps = { vision: p?.vision, pdf: p?.pdf };
  for (const file of fileList) {
    if (state.pending.length >= MAX_ATTACHMENTS) { toast(t('attachTooMany')); break; }
    try {
      const result = await prepareFile(file, caps);
      if (result.ok) state.pending.push(result.attachment);
      else toast(`${file.name}: ${t(result.reason)}`);
    } catch {
      toast(`${file.name}: ${t('attachUnsupported')}`);
    }
  }
  renderAttachBar();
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
  renderComposerHint();
}

function field(label, hint, control) {
  const target = control.id ? control : control.querySelector('input,select,textarea');
  return h('div', { class: 'row' }, h('label', { for: target?.id }, label), control, hint ? h('p', { class: 'hint' }, hint) : null);
}

function toolsCard(active) {
  const card = h('div', { class: 'card' }, h('h3', {}, t('toolsTitle')));
  if (!active?.tools) {
    card.append(h('p', { class: 'hint' }, t('toolsUnsupported')));
    return card;
  }
  card.append(h('p', { class: 'hint' }, t('toolsHint')));
  for (const cap of state.capabilities) {
    const key = GROUP_LABEL[cap.id];
    if (!key) continue;
    const box = h('input', { type: 'checkbox', id: `tool-${cap.id}`, ...(cap.available && state.settings.tools[cap.id] !== false ? { checked: true } : {}), ...(cap.available ? {} : { disabled: true }) });
    box.addEventListener('change', () => {
      state.settings.tools[cap.id] = box.checked;
      persistSettings();
      renderComposerHint();
    });
    card.append(
      h(
        'label', { class: 'check', for: box.id },
        box,
        h('span', {}, h('strong', {}, t(key)), h('small', {}, `${t(`${key}_d`)}${cap.available ? '' : ` (${t('toolsOffByServer')})`}`)),
      ),
    );
  }
  return card;
}

async function openPreview(payload) {
  try {
    const res = await api('/api/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showPreview(data.url);
  } catch (err) {
    toast(err.message);
  }
}
const previewFiles = (files) => openPreview({ files });

function showPreview(url) {
  document.querySelector('.preview-modal')?.remove();
  const close = () => { modal.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const frame = h('iframe', { class: 'preview-frame', title: t('preview'), src: url, sandbox: 'allow-scripts allow-pointer-lock allow-modals allow-forms' });
  const modal = h('div', { class: 'preview-modal', onclick: (e) => { if (e.target === modal) close(); } },
    h('div', { class: 'preview-box', role: 'dialog', 'aria-label': t('preview') },
      h('div', { class: 'preview-bar' },
        h('strong', {}, t('preview')),
        h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener noreferrer' }, t('openTab')),
        iconBtn('close', t('close'), close)),
      frame,
      h('div', { class: 'preview-note' }, t('previewNote'))));
  document.addEventListener('keydown', onKey);
  document.body.append(modal);
}

async function downloadZip(dir = '') {
  try {
    const res = await api(`/api/files.zip${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    downloadBlob(`${dir.split('/').pop() || 'sky-workspace'}.zip`, await res.blob());
  } catch (err) {
    toast(err.message);
  }
}

function filesCard() {
  const list = h('div', { class: 'files' });
  const load = async () => {
    try {
      const res = await api('/api/files');
      const { files = [] } = await res.json();
      list.replaceChildren(
        ...(files.length
          ? files.map((f) =>
              h(
                'div', { class: 'file-row' },
                h('span', { class: 'file-name', dir: 'ltr' }, f.name),
                h('span', { class: 'hint', dir: 'ltr' }, formatSize(f.size)),
                ...(/\.html?$/i.test(f.name)
                  ? [iconBtn('play', t('preview'), () => openPreview({ dir: f.name.includes('/') ? f.name.slice(0, f.name.lastIndexOf('/')) : '' }))]
                  : []),
                iconBtn('download', t('download'), () => downloadWorkspaceFile(f.name)),
                iconBtn('trash', t('delete'), async () => {
                  if (!confirm(t('confirmDelete'))) return;
                  await api(`/api/files/${f.name.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
                  load();
                }),
              ),
            )
          : [h('p', { class: 'hint' }, t('filesEmpty'))]),
      );
    } catch {
      list.replaceChildren(h('p', { class: 'hint' }, t('offline')));
    }
  };
  load();
  return h('div', { class: 'card' }, h('h3', {}, t('filesTitle')), h('p', { class: 'hint' }, t('filesHint')), list,
    h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: load }, t('refresh')),
      h('button', { type: 'button', class: 'btn', onclick: () => downloadZip() }, t('downloadZip'))));
}

function installCard() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const card = h('div', { class: 'card' }, h('h3', {}, t('installTitle')));
  if (standalone) {
    card.append(h('p', { class: 'hint' }, t('installed')));
    return card;
  }
  card.append(h('p', { class: 'hint' }, t('installHint')));
  if (state.installPrompt) {
    card.append(h('div', { class: 'btn-row' }, h('button', {
      type: 'button', class: 'btn primary',
      onclick: async () => {
        const ev = state.installPrompt;
        state.installPrompt = null;
        await ev.prompt();
        renderSettings();
      },
    }, t('installBtn'))));
  }
  if (/iphone|ipad|ipod/i.test(navigator.userAgent)) card.append(h('p', { class: 'hint' }, t('installIos')));
  return card;
}

function keyField(providerId) {
  const p = state.providers.find((x) => x.id === providerId);
  if (!p?.keyEditable) return null;
  const input = h('input', { class: 'field', id: 'setKey', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('keyPlaceholder'), dir: 'ltr' });
  const send = async (method, body) => {
    const res = await api(`/api/keys/${encodeURIComponent(p.id)}`, { method, headers: { 'content-type': 'application/json' }, body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  };
  const save = async () => {
    const key = input.value.trim();
    if (!key) return;
    try {
      await send('PUT', JSON.stringify({ key }));
      input.value = ''; // the key is never kept in the page
      await loadProviders();
      renderSettings();
      toast(t('keySaved'));
    } catch (err) {
      toast(err.message);
    }
  };
  const remove = async () => {
    if (!confirm(t('keyConfirmRemove'))) return;
    try {
      await send('DELETE');
      await loadProviders();
      renderSettings();
    } catch (err) {
      toast(err.message);
    }
  };
  const status = p.keySource === 'saved' ? t('keyStatusSaved') : p.keySource === 'env' ? t('keyStatusEnv') : t('keyStatusNone');
  return field(t('apiKey'), `${status} ${t('keyHint')}`, h('div', { class: 'inline' },
    input,
    h('button', { type: 'button', class: 'btn primary', onclick: save }, t('keySave')),
    p.keySource === 'saved' ? h('button', { type: 'button', class: 'btn danger', onclick: remove }, t('keyRemove')) : null));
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
    renderSettings();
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
      keyField(providerSelect.value),
      field(t('model'), t('modelHint'), h('div', { class: 'inline' }, modelInput, h('button', { type: 'button', class: 'btn', onclick: loadModels }, t('loadModels')), modelList)),
      field(t('temperature'), t('temperatureHint'), temp),
      field(t('systemPrompt'), t('systemPromptHint'), system),
    ),
    toolsCard(active),
    filesCard(),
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
    installCard(),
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
            attachData.clear();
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
  renderComposerHint();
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
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.streaming) stopStreaming();
    else sendMessage(input.value);
  });

  // Attachments: button, drag & drop.
  const fileInput = $('#fileInput');
  $('#attachBtn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; $('#dropOverlay').hidden = false; } });
  document.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').hidden = true; } });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#dropOverlay').hidden = true;
    if (location.hash !== '#/settings') addFiles([...e.dataTransfer.files]);
  });

  // Live preview of html/svg code blocks (sandboxed iframe).
  $('#thread').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-preview-code]');
    if (!btn) return;
    const block = btn.closest('.code-block');
    const lang = block?.querySelector('.code-lang')?.textContent?.toLowerCase() || '';
    let code = block?.querySelector('code')?.textContent || '';
    if (lang === 'svg') code = `<!doctype html><meta charset="utf-8"><body>${code}</body>`;
    previewFiles({ 'index.html': code });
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

  // Access-token unlock screen.
  $('#unlockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setToken($('#unlockInput').value.trim());
    await loadProviders();
    const err = $('#unlockErr');
    err.hidden = !state.unauthorized;
    err.textContent = t('unlockWrong');
    if (!state.unauthorized) { $('#unlockInput').value = ''; renderAll(); }
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (location.hash === '#/settings') renderSettings();
  });
  window.addEventListener('appinstalled', () => { state.installPrompt = null; });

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
  renderAll();
  updateSendState();
  if (location.hash === '#/settings') renderSettings();
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('/sw.js'); } catch { /* offline shell is optional */ }
  }
}

init();

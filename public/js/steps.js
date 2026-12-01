import { h } from './dom.js';
import { t } from './i18n.js';
import { icons } from './icons.js';

const LABEL = {
  web_search: 'tool_web_search',
  fetch_url: 'tool_web_read',
  run_javascript: 'tool_code',
  list_files: 'tool_files',
  read_file: 'tool_files',
  write_file: 'tool_files',
  current_time: 'tool_time',
};

const short = (s, n = 70) => {
  const flat = String(s ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};

export function toolSummary(p) {
  const i = p.input || {};
  switch (p.name) {
    case 'web_search': return short(i.query);
    case 'fetch_url': return short(i.url);
    case 'run_javascript': return short(i.code, 60);
    case 'read_file':
    case 'write_file': return short(i.path);
    case 'current_time': return short(i.timezone);
    default: return '';
  }
}

export function toolInputText(p) {
  const i = p.input || {};
  if (p.name === 'run_javascript' && typeof i.code === 'string') return i.code;
  if (p.name === 'write_file') return `${i.path ?? ''}\n\n${String(i.content ?? '').slice(0, 1500)}`;
  return Object.keys(i).length ? JSON.stringify(i, null, 2) : '';
}

/**
 * One collapsible "step" for a tool call inside an assistant message.
 * Everything is set as text (never innerHTML), so tool output cannot inject markup.
 */
export function toolNode(part, { open, onToggle, onDownload }) {
  const status = part.status || 'running';
  const label = LABEL[part.name] ? t(LABEL[part.name]) : part.name;
  const statusText = status === 'running' ? t('toolRunning') : status === 'error' ? t('toolFailed') : t('toolDone');

  const input = toolInputText(part);
  const body = h('div', { class: 'tool-body' });
  if (input) body.append(h('div', { class: 'tool-label' }, t('toolInput')), h('pre', { class: 'tool-pre', dir: 'ltr' }, input));
  if (part.output) body.append(h('div', { class: 'tool-label' }, t('toolOutput')), h('pre', { class: 'tool-pre', dir: 'ltr' }, part.output));
  if (part.file) {
    body.append(
      h('button', { type: 'button', class: 'btn tool-dl', onclick: () => onDownload(part.file) },
        h('span', { html: icons.download }), `${t('download')}: ${part.file}`),
    );
  }

  const node = h(
    'details',
    { class: `tool ${status}`, ...(open ? { open: true } : {}) },
    h(
      'summary',
      {},
      h('span', { class: 'tool-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'tool-name' }, label),
      h('span', { class: 'tool-sum', dir: 'auto' }, toolSummary(part)),
      h('span', { class: 'tool-status' }, statusText),
    ),
    body,
  );
  node.addEventListener('toggle', () => onToggle(part.id, node.open));
  return node;
}

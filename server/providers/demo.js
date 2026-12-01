const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

/**
 * Offline "provider" with NO artificial intelligence. It streams a fixed
 * showcase answer so the UI (streaming, Markdown, code, tables) can be tried
 * and tested without any API key. It is clearly labelled as a demo in the UI.
 */
export function createDemo() {
  return {
    id: 'demo',
    info() {
      return {
        id: 'demo',
        name: 'Demo (no AI)',
        type: 'demo',
        configured: true,
        local: true,
        needsKey: false,
        defaultModel: 'demo',
        envVars: [],
        tools: false,
        vision: true,
        pdf: true,
      };
    },
    configured: () => true,
    defaultModel: () => 'demo',
    async listModels() {
      return ['demo'];
    },
    async *stream({ messages, signal }) {
      const lastMsg = [...messages].reverse().find((m) => m.role === 'user');
      const last = lastMsg?.content || '';
      const files = (lastMsg?.attachments || []).map((a) => `\`${a.name}\``);
      const quote = last.split('\n').slice(0, 3).join('\n> ').slice(0, 300);
      const text = [
        '## Sky demo mode',
        '',
        'This answer is **canned text**, not real AI. Add an API key to `.env` and pick a provider in **Settings** to get real replies.',
        '',
        `You wrote:`,
        `> ${quote}`,
        ...(files.length ? ['', `Received ${files.length} attachment(s): ${files.join(', ')} (the demo does not read them).`] : []),
        '',
        '### What the interface can render',
        '',
        '- Lists, **bold**, *italic*, ~~strike~~ and `inline code`',
        '- [Links](https://example.com) (http/https/mailto only)',
        '',
        '| Feature | Status |',
        '| --- | --- |',
        '| Streaming | yes |',
        '| Tables | yes |',
        '',
        '```js',
        'function hello(name) {',
        '  return `Hello, ${name}!`;',
        '}',
        '```',
      ].join('\n');

      for (let i = 0; i < text.length; i += 6) {
        if (signal?.aborted) return;
        yield text.slice(i, i + 6);
        await sleep(8, signal);
      }
    },
  };
}

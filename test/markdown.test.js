import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../public/js/markdown.js';

test('escapes raw HTML and scripts', () => {
  const html = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('blocks javascript: and data: links, allows https', () => {
  assert.ok(!renderMarkdown('[x](javascript:alert(1))').includes('<a '));
  assert.ok(!renderMarkdown('[x](data:text/html;base64,AAAA)').includes('<a '));
  const ok = renderMarkdown('[Sky](https://example.com/a?b=1&c=2)');
  assert.match(ok, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow">Sky<\/a>/);
});

test('link text cannot break out of the attribute', () => {
  const html = renderMarkdown('[a](https://x.com/"onmouseover="alert(1))');
  assert.ok(!/onmouseover=/.test(html.replace(/&quot;/g, '')) || !html.includes('" onmouseover'));
  assert.ok(!html.includes('"onmouseover="'));
});

test('renders fenced code with language and escapes its content', () => {
  const html = renderMarkdown('```js\nconst a = "<b>";\n```');
  assert.match(html, /class="code-lang">js</);
  assert.ok(html.includes('&lt;b&gt;'));
  assert.ok(html.includes('data-copy-code'));
});

test('an unclosed fence (streaming) still renders as code', () => {
  const html = renderMarkdown('Text\n\n```py\nprint(1)');
  assert.ok(html.includes('<pre><code>print(1)</code></pre>'));
});

test('renders headings, bold, italic, strike and inline code', () => {
  const html = renderMarkdown('# Title\n\n**b** *i* ~~s~~ `c<d>`');
  assert.ok(html.includes('<h1>Title</h1>'));
  assert.ok(html.includes('<strong>b</strong>'));
  assert.ok(html.includes('<em>i</em>'));
  assert.ok(html.includes('<del>s</del>'));
  assert.ok(html.includes('<code>c&lt;d&gt;</code>'));
});

test('renders nested lists', () => {
  const html = renderMarkdown('- one\n  - two\n- three\n\n1. a\n2. b');
  assert.match(html, /<ul><li>one<ul><li>two<\/li><\/ul><\/li><li>three<\/li><\/ul>/);
  assert.match(html, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
});

test('renders tables with alignment', () => {
  const html = renderMarkdown('| A | B |\n| :-: | --: |\n| 1 | 2 |');
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('<th class="align-center">A</th>'));
  assert.ok(html.includes('<td class="align-right">2</td>'));
});

test('renders blockquotes and horizontal rules', () => {
  const html = renderMarkdown('> quote\n\n---');
  assert.ok(html.includes('<blockquote><p>quote</p></blockquote>'));
  assert.ok(html.includes('<hr>'));
});

test('never emits inline style attributes or event handlers', () => {
  const html = renderMarkdown('# a\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n\n[l](https://a.b)');
  assert.ok(!/\sstyle=/.test(html));
  assert.ok(!/\son\w+=/.test(html));
});

test('html and svg code blocks get a Preview button, other languages do not', () => {
  assert.ok(renderMarkdown('```html\n<b>x</b>\n```').includes('data-preview-code'));
  assert.ok(renderMarkdown('```SVG\n<svg/>\n```').includes('data-preview-code'));
  assert.ok(!renderMarkdown('```js\nlet a\n```').includes('data-preview-code'));
  assert.ok(renderMarkdown('```js\nlet a\n```').includes('data-copy-code'));
});

/**
 * Minimal Server-Sent-Events parser for fetch() response bodies.
 * Yields { event, data } for every complete event block.
 */
export async function* parseSSE(body) {
  const decoder = new TextDecoder();
  let buffer = '';

  const parseBlock = (block) => {
    let event = 'message';
    const data = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      const sep = rawLine.indexOf(':');
      const field = sep === -1 ? rawLine : rawLine.slice(0, sep);
      let value = sep === -1 ? '' : rawLine.slice(sep + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    return data.length ? { event, data: data.join('\n') } : null;
  };

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
      const block = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      const evt = parseBlock(block);
      if (evt) yield evt;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    const evt = parseBlock(buffer);
    if (evt) yield evt;
  }
}

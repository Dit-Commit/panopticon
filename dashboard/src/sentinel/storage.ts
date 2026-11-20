/** Bound the UTF-8 size before attempting to parse a local record. */
export function parseStoredJson(text: string, maxBytes: number): unknown {
  if (text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new Error('The saved record is too large.');
  }
  return JSON.parse(text);
}

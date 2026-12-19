export type IncidentUpdateSegment =
  | { type: 'text'; value: string }
  | { type: 'link'; value: string }
  | { type: 'image'; value: string };

const IMAGE_URL_PATTERN = /\.(?:avif|bmp|gif|jpe?g|png|webp)(?:[?#]|$)/i;
const UPDATE_URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;
const TRAILING_PUNCTUATION_PATTERN = /[),.;!?]+$/;

export function parseIncidentUpdateText(text: string): IncidentUpdateSegment[] {
  const segments: IncidentUpdateSegment[] = [];
  const urlPattern = new RegExp(UPDATE_URL_PATTERN.source, UPDATE_URL_PATTERN.flags);
  let cursor = 0;
  let match: RegExpExecArray | null;
  const appendText = (value: string) => {
    if (!value) return;
    const lastSegment = segments[segments.length - 1];
    if (lastSegment?.type === 'text') lastSegment.value += value;
    else segments.push({ type: 'text', value });
  };

  while ((match = urlPattern.exec(text)) !== null) {
    const rawUrl = match[0];
    const url = rawUrl.replace(TRAILING_PUNCTUATION_PATTERN, '');
    if (!url) continue;

    if (match.index > cursor) appendText(text.slice(cursor, match.index));

    segments.push({
      type: IMAGE_URL_PATTERN.test(url) ? 'image' : 'link',
      value: url,
    });

    const end = match.index + rawUrl.length;
    const punctuation = rawUrl.slice(url.length);
    if (punctuation) appendText(punctuation);
    cursor = end;
  }

  if (cursor < text.length) appendText(text.slice(cursor));

  return segments.length > 0 ? segments : [{ type: 'text', value: text }];
}

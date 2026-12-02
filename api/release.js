// Kalendereintrag (.ics) für den Erscheinungstag eines Films: ganztägig, Erinnerung um 9 Uhr.
// Aufruf: /api/release?title=…&date=YYYY-MM-DD&ref=movie/123&lang=de

function escapeText(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

// Zeilen länger als 75 Bytes werden nach dem Standard umgebrochen (Folgezeile beginnt mit Leerzeichen)
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let current = '';
  for (const char of line) {
    const limit = parts.length ? 74 : 75;
    if (Buffer.byteLength(current + char, 'utf8') > limit) {
      parts.push(current);
      current = char;
    } else current += char;
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
}

function nextDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

export function releaseIcs(params) {
  const title = String(params.title || '').trim().slice(0, 200);
  const date = String(params.date || '');
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const ref = /^(movie|tv)\/\d+$/.test(String(params.ref || '')) ? String(params.ref) : '';
  const link = ref ? `https://www.themoviedb.org/${ref}` : '';
  const german = params.lang === 'de';
  const outToday = german ? `${title} ist heute draussen.` : `${title} is out today.`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MoviePlot//Releases//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:movieplot-${ref.replace('/', '-') || encodeURIComponent(title)}-${date}@movieplot`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${date.replace(/-/g, '')}`,
    `DTEND;VALUE=DATE:${nextDay(date).replace(/-/g, '')}`,
    `SUMMARY:${escapeText(`🍿 ${title}`)}`,
    `DESCRIPTION:${escapeText(link ? `${outToday}\n${link}` : outToday)}`,
    ...(link ? [`URL:${link}`] : []),
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(outToday)}`,
    'TRIGGER;RELATED=START:PT9H',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'release';
  return { body: `${lines.map(fold).join('\r\n')}\r\n`, filename: `movieplot-${slug}.ics` };
}

export default async function handler(req, res) {
  const raw = typeof req === 'string' ? req : req?.url || '/';
  const url = new URL(raw, 'http://127.0.0.1');
  const result = releaseIcs(Object.fromEntries(url.searchParams));
  const status = result ? 200 : 400;
  const headers = result
    ? {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${result.filename}"`,
      'Cache-Control': 'no-store',
    }
    : { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
  const body = result ? result.body : 'Missing title or date';
  if (res && typeof res.writeHead === 'function') {
    res.writeHead(status, headers);
    res.end(body);
    return undefined;
  }
  return new Response(body, { status, headers });
}

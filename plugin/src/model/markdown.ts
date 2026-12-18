/* GitHub's tables, cut out of a Markdown text (fenced code left alone). */

export interface Table {
  head: string[];
  rows: string[][];
}

function cells(line: string): string[] {
  const s = line
    .trim()
    .replace(/^\|/, '')
    .replace(/([^\\])\|$/, '$1');
  const out: string[] = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '`') {
      code = !code;
      cur += s[i];
    } else if (s[i] === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  // An unpaired backtick swallowed the bars after it: cut without minding code.
  if (code) return s.split(/(?<!\\)\|/).map(x => x.trim().replace(/\\\|/g, '|'));
  out.push(cur.trim());
  return out;
}

const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

export function splitMarkdown(text: string): (string | Table)[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: (string | Table)[] = [];
  let buf: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (buf.some(l => l.trim())) out.push(buf.join('\n'));
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = /^\s*(```+|~~~+)/.exec(l);
    if (f)
      fence =
        fence === null ? f[1] : f[1][0] === fence[0] && f[1].length >= fence.length ? null : fence;
    if (
      fence === null &&
      !f &&
      l.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].includes('-') &&
      RULE.test(lines[i + 1]) &&
      cells(l).length === cells(lines[i + 1]).length
    ) {
      flush();
      const head = cells(l);
      const rows: string[][] = [];
      i += 2;
      for (; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) {
        const c = cells(lines[i]);
        rows.push(head.map((_, j) => c[j] ?? ''));
      }
      i--;
      out.push({ head, rows });
    } else buf.push(l);
  }
  flush();
  return out;
}

/* Places in the text of a YAML file, for changes that leave the rest of it alone. */

export const lineStart = (s: string, at: number) => s.lastIndexOf('\n', at - 1) + 1;

/** The end of a line, before its line break. */
export const lineEnd = (s: string, at: number) => {
  const n = s.indexOf('\n', at);
  return n < 0 ? s.length : s[n - 1] === '\r' ? n - 1 : n;
};

export const columnOf = (s: string, at: number) => at - lineStart(s, at);
export const indentOf = (line: string) => /^ */.exec(line)?.[0].length ?? 0;
export const pad = (lines: string[], n: number) => lines.map(l => (l ? ' '.repeat(n) + l : ''));

function endWhere(s: string, at: number, inside: (line: string) => boolean): number {
  let end = lineEnd(s, at);
  for (let from = s.indexOf('\n', end) + 1; from > 0; ) {
    const to = lineEnd(s, from);
    const line = s.slice(from, to);
    // A comment may stand further left than the lines it is among.
    if (line.trim() && (inside(line) || !/^\s*#/.test(line))) {
      if (/^(---|\.\.\.)(\s|$)/.test(line) || !inside(line)) break;
      end = to;
    }
    from = s.indexOf('\n', to) + 1;
  }
  return end;
}

/** The end of the block map that starts at `at`: its last line that is not blank and not further left. */
export function blockEnd(s: string, at: number): number {
  const col = columnOf(s, at);
  return endWhere(s, at, l => indentOf(l) >= col);
}

/** The end of the key at `at` and what is below it; a list may start in the key's own column. */
export function pairEnd(s: string, at: number): number {
  const col = columnOf(s, at);
  return endWhere(s, at, l => indentOf(l) > col || (indentOf(l) === col && /^ *-(\s|$)/.test(l)));
}

/**
 * A new text, its lines ended with \n, in the line ends of the one it
 * replaces. In a file that mixes them, a line that stays keeps its own.
 */
export function withEnds(old: string, next: string, file: string): string {
  const plain = next.replace(/\r\n/g, '\n');
  if (!file.includes('\r\n')) return plain;
  if (!/(^|[^\r])\n/.test(file)) return plain.replace(/\n/g, '\r\n');
  const [a, b] = [old.split('\n'), plain.split('\n')];
  const same = (i: number, j: number) => a[i].replace(/\r$/, '') === b[j];
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && same(head, head)) head++;
  let tail = 0;
  while (tail < most - head && same(a.length - 1 - tail, b.length - 1 - tail)) tail++;
  return b
    .map((l, i) => {
      if (i === b.length - 1) return l;
      const from =
        i >= b.length - tail
          ? i - b.length + a.length
          : i < head || a.length === b.length
          ? i
          : Math.max(head - 1, 0);
      return a[from]?.endsWith('\r') ? `${l}\r` : l;
    })
    .join('\n');
}

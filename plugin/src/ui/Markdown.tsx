/*
 * READMEs, changelogs and release notes: Markdown from other people, so no
 * raw HTML, links open elsewhere, and only images with a full address.
 * Tables (GitHub's, which the parser does not know) are cut out and drawn
 * here: half of a chart's README is its table of values.
 */

import Box from '@mui/material/Box';
import React from 'react';
import ReactMarkdown from 'react-markdown';
import { splitMarkdown, Table } from '../model/markdown';
import { useTokens } from './useTokens';

const COMPONENTS: any = {
  a: ({ href, children }: any) =>
    /^https?:/.test(href ?? '') ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  img: ({ src, alt }: any) =>
    /^https:/.test(src ?? '') ? (
      <img src={src} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" />
    ) : null,
};
// A cell is one line: its paragraph would only add margins.
const INLINE: any = { ...COMPONENTS, p: ({ children }: any) => <>{children}</> };

function TableView({ table }: { table: Table }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {table.head.map((c, i) => (
              <th key={i}>
                <ReactMarkdown skipHtml components={INLINE}>
                  {c}
                </ReactMarkdown>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>
                  <ReactMarkdown skipHtml components={INLINE}>
                    {c}
                  </ReactMarkdown>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const Markdown = React.memo(function Markdown({ text }: { text: string }) {
  const t = useTokens();
  const parts = React.useMemo(() => splitMarkdown(text), [text]);
  return (
    <Box
      sx={{
        fontSize: t.type.body,
        lineHeight: 1.6,
        overflowWrap: 'anywhere',
        '& h1, & h2, & h3, & h4': { lineHeight: 1.3, mt: 2.5, mb: 1, fontWeight: 600 },
        '& > h1:first-of-type': { mt: 0 },
        '& h1': { fontSize: '1.25rem' },
        '& h2': { fontSize: '1.125rem' },
        '& h3, & h4': { fontSize: '1rem' },
        '& p, & ul, & ol': { my: 1, maxWidth: '80ch' },
        '& a': { color: t.accent },
        '& img': { maxWidth: '100%', maxHeight: 420 },
        '& code': {
          fontFamily: t.font.mono,
          fontSize: '0.92em',
          background: t.hover,
          px: 0.4,
          borderRadius: '2px',
        },
        '& pre': {
          p: 1.5,
          overflow: 'auto',
          background: t.sunken,
          border: `1px solid ${t.rule}`,
          borderRadius: `${t.radius.panel}px`,
        },
        '& pre code': { background: 'none', p: 0 },
        '& blockquote': { m: 0, pl: 1.5, borderLeft: `3px solid ${t.rule}`, color: t.muted },
        '& .scroll': { overflowX: 'auto', my: 1.5 },
        '& table': { borderCollapse: 'collapse', fontSize: '0.8125rem' },
        '& th, & td': {
          textAlign: 'left',
          verticalAlign: 'top',
          px: 1,
          py: 0.6,
          borderBottom: `1px solid ${t.rule}`,
          minWidth: 80,
        },
        '& th': { fontWeight: 600, color: t.muted },
      }}
    >
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <ReactMarkdown key={i} skipHtml components={COMPONENTS}>
            {p}
          </ReactMarkdown>
        ) : (
          <TableView key={i} table={p} />
        )
      )}
    </Box>
  );
});

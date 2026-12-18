/* Text to read (YAML, manifests, logs) with copy and download; text to write, in Headlamp's own editor; and a diff. */

import Editor from '@monaco-editor/react';
import Box from '@mui/material/Box';
import { useTheme } from '@mui/material/styles';
import React from 'react';
import { diffLines, withContext } from '../model/diff';
import { IconAction } from './kit';
import { STATE } from './tokens';
import { useTokens } from './useTokens';

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function CodeView({
  text,
  label,
  file,
  maxHeight = 560,
}: {
  text: string;
  label: string;
  file?: string;
  maxHeight?: number | string;
}) {
  const t = useTokens();
  const [copied, setCopied] = React.useState(false);
  return (
    <Box sx={{ position: 'relative' }}>
      <Box
        sx={{
          position: 'absolute',
          top: 4,
          right: 12,
          display: 'flex',
          background: t.sunken,
          borderRadius: '4px',
        }}
      >
        <IconAction
          icon={copied ? 'mdi:check' : 'mdi:content-copy'}
          label={copied ? 'Copied' : 'Copy'}
          onClick={() => {
            navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        />
        {file && (
          <IconAction
            icon="mdi:download-outline"
            label={`Download ${file}`}
            onClick={() => download(file, text)}
          />
        )}
      </Box>
      <Box
        component="pre"
        tabIndex={0}
        aria-label={label}
        sx={{
          m: 0,
          p: 1.5,
          pr: 9,
          maxHeight,
          overflow: 'auto',
          fontFamily: t.font.mono,
          fontSize: t.type.small,
          lineHeight: 1.55,
          background: t.sunken,
          border: `1px solid ${t.rule}`,
          borderRadius: `${t.radius.panel}px`,
          '&:focus-visible': { outline: `2px solid ${t.focus}` },
        }}
      >
        {text || '(empty)'}
      </Box>
    </Box>
  );
}

export function CodeEditor({
  value,
  onChange,
  label,
  height = 420,
  language = 'yaml',
  readOnly,
}: {
  value: string;
  onChange?: (v: string) => void;
  label: string;
  height?: number | string;
  language?: string;
  readOnly?: boolean;
}) {
  const t = useTokens();
  const dark = useTheme().palette.mode === 'dark';
  return (
    <Box
      sx={{
        border: `1px solid ${t.rule}`,
        borderRadius: `${t.radius.panel}px`,
        overflow: 'hidden',
      }}
      role="group"
      aria-label={label}
    >
      <Editor
        height={height}
        language={language}
        theme={dark ? 'vs-dark' : 'light'}
        value={value}
        onChange={v => onChange?.(v ?? '')}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          scrollBeyondLastLine: false,
          readOnly,
          tabSize: 2,
          wordWrap: 'on',
          ariaLabel: label,
          automaticLayout: true,
          padding: { top: 8 },
        }}
        loading={<Box sx={{ p: 2, color: t.muted }}>Opening the editor…</Box>}
      />
    </Box>
  );
}

export function Diff({
  before,
  after,
  label,
  maxHeight = 420,
  empty = 'No difference.',
}: {
  before: string;
  after: string;
  label: string;
  maxHeight?: number | string;
  empty?: string;
}) {
  const t = useTokens();
  const lines = React.useMemo(
    () => (before === after ? [] : withContext(diffLines(before, after), 3)),
    [before, after]
  );
  if (!lines.length) return <Box sx={{ color: t.muted, fontSize: t.type.body }}>{empty}</Box>;
  return (
    <Box
      component="pre"
      tabIndex={0}
      aria-label={label}
      sx={{
        m: 0,
        p: 1.25,
        maxHeight,
        overflow: 'auto',
        fontFamily: t.font.mono,
        fontSize: t.type.small,
        lineHeight: 1.5,
        background: t.sunken,
        border: `1px solid ${t.rule}`,
        borderRadius: `${t.radius.panel}px`,
        '&:focus-visible': { outline: `2px solid ${t.focus}` },
      }}
    >
      {lines.map((l, i) => (
        <Box
          key={i}
          component="div"
          sx={{
            whiteSpace: 'pre',
            px: 0.5,
            color: l.kind === 'gap' ? t.muted : undefined,
            fontStyle: l.kind === 'gap' ? 'italic' : undefined,
            background:
              l.kind === 'add' ? `${STATE.ok}22` : l.kind === 'del' ? `${STATE.err}22` : undefined,
          }}
        >
          {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : l.kind === 'gap' ? '  … ' : '  '}
          {l.text}
        </Box>
      ))}
    </Box>
  );
}

/*
 * The shop window: an application's icon under an arch, the one shape that
 * says "Galleria". A package without an icon gets its initial.
 */

import { Icon } from '@iconify/react';
import Box from '@mui/material/Box';
import React from 'react';
import { currentCluster, kreq } from '../api/client';
import { useTokens } from './useTokens';

const blobs = new Map<string, Promise<string | null>>();

/** An image behind the API server (an operator's icon), asked with Headlamp's session. */
function apiImage(path: string): Promise<string | null> {
  const k = `${currentCluster()}${path}`;
  let p = blobs.get(k);
  if (!p) {
    p = kreq(path, { json: false })
      .then((r: Response) => r.blob())
      .then(b => (b.size && /^image\//.test(b.type) ? URL.createObjectURL(b) : null))
      .catch(() => null);
    blobs.set(k, p);
  }
  return p;
}

function useSeen(ref: React.RefObject<HTMLElement>): boolean {
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const o = new IntersectionObserver(e => e.some(x => x.isIntersecting) && setSeen(true), {
      rootMargin: '200px',
    });
    o.observe(el);
    return () => o.disconnect();
  }, [ref, seen]);
  return seen;
}

export function AppIcon({
  src,
  path,
  name,
  size = 44,
  kind,
  onBand,
}: {
  src?: string;
  path?: string;
  name: string;
  size?: number;
  kind?: 'operator';
  onBand?: boolean;
}) {
  const t = useTokens();
  const ref = React.useRef<HTMLDivElement>(null);
  const seen = useSeen(ref);
  const [url, setUrl] = React.useState<string | null>(null);
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => {
    setBroken(false);
    // Only images from the web: a chart names its icon freely.
    if (src && /^(https?:|data:image\/)/.test(src)) {
      setUrl(src);
      return;
    }
    setUrl(null);
    if (!path || !seen) return;
    let alive = true;
    apiImage(path).then(u => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [src, path, seen]);
  return (
    <Box
      ref={ref}
      aria-hidden
      sx={{
        flex: 'none',
        width: size,
        height: Math.round(size * 1.14),
        borderRadius: `${size}px ${size}px ${t.radius.panel}px ${t.radius.panel}px`,
        border: `1px solid ${onBand ? t.bandEdge : t.rule}`,
        // Icons are drawn for light ground; a window is lit from inside in both themes.
        background: t.dark || onBand ? '#E9ECF5' : t.sunken,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        pt: `${Math.round(size * 0.08)}px`,
        color: '#3B4463',
        fontWeight: 700,
        fontSize: size * 0.4,
        overflow: 'hidden',
      }}
    >
      {url && !broken ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          style={{ width: size * 0.62, height: size * 0.62, objectFit: 'contain' }}
        />
      ) : kind === 'operator' ? (
        <Icon icon="mdi:cog-outline" width={size * 0.5} />
      ) : (
        (name.replace(/[^a-zA-Z0-9]/g, '')[0] ?? '?').toUpperCase()
      )}
    </Box>
  );
}

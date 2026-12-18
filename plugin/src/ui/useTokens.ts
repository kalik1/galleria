import { useTheme } from '@mui/material/styles';
import { GalleriaTokens, galleriaTokens } from './tokens';

/** Galleria tokens for the current Headlamp theme (light or dark). */
export function useTokens(): GalleriaTokens {
  return galleriaTokens(useTheme());
}

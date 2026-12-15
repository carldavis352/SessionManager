import { boardStyle } from './board-style.ts';

/** Private board packages are data. Only known palette keys can become CSS properties. */
export const palette = ['bg', 'surface', 'surface-2', 'border', 'text', 'muted', 'accent', 'accent-text',
  'todo', 'doing', 'review', 'done'] as const;
export type BoardTheme = {
  id: string;
  name: string;
  colors: Record<typeof palette[number], string>;
  shape: 'square' | 'rounded' | 'pill';
  font: 'system' | 'condensed' | 'mono';
  compact: boolean;
  heading?: string;
  labels?: Partial<Record<'todo' | 'doing' | 'review' | 'done', string>>;
  logo?: string;
  stylesheet?: string;
  overview?: boolean;
};

export const themeId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(id) && id !== 'default';

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function label(x: unknown): x is string {
  return typeof x === 'string' && !!x.trim() && x.length <= 64 && !/[\x00-\x1f]/.test(x);
}

export function isBoardTheme(x: unknown): x is BoardTheme {
  if (!record(x) || !themeId(x.id) || !label(x.name) || typeof x.compact !== 'boolean') return false;
  const { colors, shape, font, labels, logo } = x;
  return record(colors) && Object.keys(colors).length === palette.length && palette.every(k => typeof colors[k] === 'string' && /^#[\da-f]{6}$/i.test(colors[k]))
    && (shape === 'square' || shape === 'rounded' || shape === 'pill')
    && (font === 'system' || font === 'condensed' || font === 'mono')
    && (x.heading === undefined || label(x.heading))
    && (labels === undefined || (record(labels) && Object.entries(labels).every(([k, v]) =>
      ['todo', 'doing', 'review', 'done'].includes(k) && label(v))))
    && (x.overview === undefined || typeof x.overview === 'boolean')
    && (x.stylesheet === undefined || boardStyle(x.stylesheet) !== null)
    && (logo === undefined || (typeof logo === 'string' && logo.length < 180000 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(logo)));
}

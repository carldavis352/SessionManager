/** A small CSS subset for private board packages. No arbitrary selectors, network
 * resources, positioning, generated text, or access outside the board. */
const properties = new Set((
  'color background-color background-image font-family font-size font-weight font-stretch letter-spacing line-height ' +
  'text-transform text-align padding padding-left padding-right padding-top padding-bottom gap border border-radius ' +
  'border-left border-right border-top border-bottom border-color margin-left margin-right margin-top margin-bottom ' +
  'grid-template-columns grid-template-rows align-items justify-content flex-direction flex-wrap flex-grow order'
).split(' '));

const target = /^(?:root|(?:\.[a-z][a-z0-9-]*|h[123]|button|select|strong|small|summary)(?:[:](?:first-child|last-child|hover|nth-child\([1-9]\)))?(?: (?:\.[a-z][a-z0-9-]*|h[123]|button|select|strong|small|summary)){0,3})$/;
const functions = new Set(['linear-gradient', 'var', 'minmax', 'repeat', 'clamp', 'rgb']);

/** Compile only validated, flat rules. Desktop rules use the existing mobile breakpoint. */
export function boardStyle(input: unknown): string | null {
  if (typeof input !== 'string' || !input.trim() || input.length > 16384) return null;
  const root = '.work-view[data-shape][data-custom]';
  let css = '';
  for (const block of input.trim().split('}').slice(0, -1)) {
    const parts = block.trim().split('{');
    if (parts.length !== 2) return null;
    const desktop = parts[0]!.startsWith('desktop ');
    const selector = parts[0]!.slice(desktop ? 8 : 0).trim();
    if (selector !== '.work-side::after' && !target.test(selector)) return null;
    const body = parts[1]!.trim();
    if (!body) return null;
    for (const item of body.split(';')) {
      if (!item.trim()) continue;
      const pair = item.split(':');
      const key = pair[0]!.trim();
      const value = pair[1]?.trim();
      if (pair.length !== 2 || !properties.has(key) || !value || !/^[a-zA-Z0-9 #.,%()-]+$/.test(value)) return null;
      if (key === 'background-image' && !value.startsWith('linear-gradient(')) return null;
      for (const fn of value.matchAll(/([a-zA-Z0-9-]+)\(/g)) if (!functions.has(fn[1]!)) return null;
      if (value.replaceAll(/var\(--(?:bg|text|stripe|accent|muted|surface|surface-2|todo|doing|review|done)\)/g, '').includes('var(')) return null;
    }
    const rule = root + (selector === 'root' ? '' : ' ' + selector) + '{' + body + '}';
    css += desktop ? '@media (min-width:761px){' + rule + '}' : rule;
  }
  return css && input.trim().endsWith('}') ? css : null;
}

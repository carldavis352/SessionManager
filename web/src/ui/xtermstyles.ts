// The terminal library writes some of its look into <style> elements it makes itself (its scroll
// bar, and the DOM renderer's sizes and colours). The page's Content-Security-Policy allows no
// inline styles, so the browser ignores those. Their rules are copied here into constructed
// style sheets instead (CSSOM, which the policy does not govern): only the library's own text,
// made from the page's own options; nothing from a session ever goes in them.

const sheets = new Map<HTMLStyleElement, CSSStyleSheet>();

function mirror(style: HTMLStyleElement): void {
  let sheet = sheets.get(style);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheets.set(style, sheet);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  try { sheet.replaceSync(style.textContent ?? ''); } catch { /* not CSS: left out */ }
}

function forget(style: HTMLStyleElement): void {
  const sheet = sheets.get(style);
  if (!sheet) return;
  sheets.delete(style);
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
}

/** Copies the terminal's own style elements under `root`, now and whenever they change. */
export function mirrorTerminalStyles(root: HTMLElement): void {
  if (typeof CSSStyleSheet === 'undefined' || !('adoptedStyleSheets' in document)) return;
  const scan = () => {
    for (const style of root.querySelectorAll('style')) mirror(style);
    for (const style of [...sheets.keys()]) if (!style.isConnected) forget(style);
  };
  new MutationObserver(records => {
    for (const r of records) {
      const target = r.target.nodeType === Node.TEXT_NODE ? r.target.parentNode : r.target;
      if (target instanceof HTMLStyleElement) mirror(target);
      for (const n of r.addedNodes) if (n instanceof HTMLStyleElement) mirror(n);
      if (r.removedNodes.length) scan();
    }
  }).observe(root, { childList: true, subtree: true, characterData: true });
  scan();
}

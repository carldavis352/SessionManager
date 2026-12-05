// The other half of keeping the editor within the page's Content-Security-Policy: inline `style`
// attributes. The policy refuses them (and says so in the console) when markup is parsed into the
// page or `setAttribute('style', …)` is called; the editor draws its lines as markup with styles
// in it. Setting styles through `element.style` is allowed. So, once the editor is loaded:
// setAttribute('style', v) sets `style.cssText` instead; and markup given to innerHTML or
// insertAdjacentHTML that holds style attributes is parsed in a document of its own (DOMParser,
// which no policy covers and where nothing runs), its style attributes are taken off and put back
// through `style.cssText` once the nodes are in place. Markup without styles goes the usual way.

const STYLED = /\sstyle\s*=/i;
/** Elements whose content markup only parses right in context (rows, options): left to the browser. */
const CONTEXTUAL = /^(table|thead|tbody|tfoot|tr|colgroup|select|optgroup|template|svg|math)$/i;

type Styled = HTMLElement | SVGElement;

/** The markup's nodes, parsed apart, and the styles to put on its elements once they are in the page. */
function parse(html: string): { nodes: Node[]; styles: [Styled, string][] } {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html');
  const styles: [Styled, string][] = [];
  for (const el of doc.body.querySelectorAll<Styled>('[style]')) {
    styles.push([el, el.getAttribute('style') ?? '']);
    el.removeAttribute('style');
  }
  return { nodes: [...doc.body.childNodes], styles };
}

const restyle = (styles: [Styled, string][]) => { for (const [el, css] of styles) el.style.cssText = css; };
const handles = (el: Element, html: string) => STYLED.test(html) && !CONTEXTUAL.test(el.localName);

export function installAttrShim(): void {
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    if (String(name).toLowerCase() === 'style' && (this instanceof HTMLElement || this instanceof SVGElement)) {
      this.style.cssText = String(value);
      return;
    }
    setAttribute.call(this, name, value);
  };

  const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (inner?.set && inner.get) {
    const set = inner.set;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      enumerable: inner.enumerable,
      get: inner.get,
      set(this: Element, value: unknown) {
        const html = String(value);
        if (!handles(this, html)) return set.call(this, value);
        const { nodes, styles } = parse(html);
        this.replaceChildren(...nodes);
        restyle(styles);
      },
    });
  }

  const adjacent = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (this: Element, where: InsertPosition, value: string) {
    const html = String(value);
    if (!handles(this, html)) return adjacent.call(this, where, value);
    const { nodes, styles } = parse(html);
    const at = where.toLowerCase();
    if (at === 'beforebegin') this.before(...nodes);
    else if (at === 'afterbegin') this.prepend(...nodes);
    else if (at === 'afterend') this.after(...nodes);
    else this.append(...nodes);
    restyle(styles);
  };
}

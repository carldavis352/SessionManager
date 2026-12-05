// Keyed updates of a list in the page: each item keeps its element from one update to the next,
// so an update moves, adds and removes only what changed (never rebuilds the list), and what has
// the focus or is being read stays where it is. Written against the few DOM methods it uses, so
// the tests can run it on tiny fakes.

export interface ListNode {
  readonly firstChild: ListNode | null;
  readonly nextSibling: ListNode | null;
  insertBefore(node: ListNode, before: ListNode | null): unknown;
  removeChild(node: ListNode): unknown;
}

/**
 * Makes `parent`'s children exactly `wanted`, in that order, moving only those out of place.
 * Children not wanted are removed. Returns how many were inserted or moved (for the tests).
 */
export function arrange<N extends ListNode>(parent: N, wanted: readonly N[]): number {
  const keep = new Set<ListNode>(wanted);
  let moved = 0;
  let at = parent.firstChild;
  for (const node of wanted) {
    // Children that are not wanted any more go as they are met.
    while (at && !keep.has(at)) {
      const next: ListNode | null = at.nextSibling;
      parent.removeChild(at);
      at = next;
    }
    if (at === node) {
      at = at.nextSibling;
      continue;
    }
    parent.insertBefore(node, at);
    moved++;
  }
  while (at) {
    const next: ListNode | null = at.nextSibling;
    parent.removeChild(at);
    at = next;
  }
  return moved;
}

/**
 * Views by key, made once and updated in place: `sync` gives the views for these items in order,
 * making the new ones and dropping those no longer listed.
 */
export class KeyedViews<T, V> {
  private views = new Map<string, V>();
  private make: (item: T, key: string) => V;
  private update: (view: V, item: T) => void;
  private dropped: (view: V) => void;

  constructor(make: (item: T, key: string) => V, update: (view: V, item: T) => void, dropped: (view: V) => void = () => {}) {
    this.make = make;
    this.update = update;
    this.dropped = dropped;
  }

  sync(items: readonly T[], keyOf: (item: T) => string): V[] {
    const seen = new Set<string>();
    const out: V[] = [];
    for (const item of items) {
      const key = keyOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      let view = this.views.get(key);
      if (!view) {
        view = this.make(item, key);
        this.views.set(key, view);
      }
      this.update(view, item);
      out.push(view);
    }
    for (const [key, view] of this.views) {
      if (seen.has(key)) continue;
      this.views.delete(key);
      this.dropped(view);
    }
    return out;
  }

  get(key: string): V | undefined {
    return this.views.get(key);
  }

  values(): IterableIterator<V> {
    return this.views.values();
  }

  clear(): void {
    for (const view of this.views.values()) this.dropped(view);
    this.views.clear();
  }
}

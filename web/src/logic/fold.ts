// The top bar on one line: where its buttons do not all fit, the ones used least go into its ⋯
// menu one by one until the rest fit, and then the name goes too. Pure: the page measures.

export interface Foldable {
  id: string;
  width: number;
  /** Folded first: lower. */
  order: number;
}

export interface FoldInput {
  /** The room on the line. */
  available: number;
  /** What always stays (the views, New session, the least the summary takes), gaps included. */
  fixed: number;
  /** The name, with its gap. */
  brand: number;
  /** The ⋯ button, with its gap, shown once anything is folded. */
  more: number;
  /** The buttons that can fold (those shown at all), each with its gap. */
  buttons: readonly Foldable[];
}

export interface Folding {
  folded: string[];
  hideBrand: boolean;
}

export function foldTopbar(input: FoldInput): Folding {
  const order = [...input.buttons].sort((a, b) => a.order - b.order);
  let width = input.fixed + input.brand + order.reduce((n, b) => n + b.width, 0);
  const folded: string[] = [];
  for (const b of order) {
    if (width <= input.available) break;
    if (!folded.length) width += input.more;
    folded.push(b.id);
    width -= b.width;
  }
  return { folded, hideBrand: width > input.available };
}

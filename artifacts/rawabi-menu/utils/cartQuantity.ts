// Quantity controls for menu cards.
//
// A menu item that has sizes / options / rice types can sit in the cart on
// several lines at once (one line per customization). The card only knows the
// total quantity of the item, so its (−) / (+) buttons need rules for which line
// they touch. These helpers are pure so they can be tested without React.

export interface QuantityLine {
  cartKey: string;
  item: { id: string };
  quantity: number;
}

/** cartKey of the only line holding this item, or null if there are none or several. */
export function findSingleLineKey<T extends QuantityLine>(lines: T[], itemId: string): string | null {
  let found: string | null = null;
  for (const line of lines) {
    if (line.item.id !== itemId) continue;
    if (found !== null) return null;
    found = line.cartKey;
  }
  return found;
}

/**
 * Lowers the item's total quantity by one. The most recently added line of that
 * item is the one reduced, and it is removed when it reaches zero.
 */
export function decrementItemLines<T extends QuantityLine>(lines: T[], itemId: string): T[] {
  let index = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].item.id === itemId) {
      index = i;
      break;
    }
  }
  if (index < 0) return lines;
  const target = lines[index];
  if (target.quantity <= 1) return lines.filter((_, i) => i !== index);
  return lines.map((line, i) => (i === index ? { ...line, quantity: line.quantity - 1 } : line));
}

/** Raises one specific line by one. */
export function incrementLine<T extends QuantityLine>(lines: T[], cartKey: string): T[] {
  if (!lines.some((line) => line.cartKey === cartKey)) return lines;
  return lines.map((line) => (line.cartKey === cartKey ? { ...line, quantity: line.quantity + 1 } : line));
}

/** Total quantity of one menu item across all its cart lines. */
export function totalQuantityForItem<T extends QuantityLine>(lines: T[], itemId: string): number {
  return lines.reduce((sum, line) => (line.item.id === itemId ? sum + line.quantity : sum), 0);
}

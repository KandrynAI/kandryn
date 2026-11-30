/**
 * Retail: a partial return from a promotional bundle.
 *
 * Tax and tender are out of scope and the page says so. The fixture models
 * only the question the rule answers: what was paid for this line.
 */
export const RETAIL_LINE = {
  description: 'Bundle item',
  originalPrice: 50,
  allocatedDiscount: 10,
};

export const RETAIL_RULE = 'Refund the original item amount after its allocated promotion discount.';

export function amountPaid(line = RETAIL_LINE): number {
  return line.originalPrice - line.allocatedDiscount;
}

/** Under this rule the refund is the amount paid, not the current price. */
export function expectedRefund(line = RETAIL_LINE): number {
  return amountPaid(line);
}

/** Whole dollars print without cents; anything else keeps two places. */
export function money(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

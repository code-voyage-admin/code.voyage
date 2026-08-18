export interface Money { amount: number; currency: string; }
export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new Error('currency mismatch');
  return { amount: a.amount + b.amount, currency: a.currency };
}

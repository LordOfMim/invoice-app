import { formatMoney } from "@/lib/money";

export type MoneyAmount = { amount: number; currency: string };

/** Amounts per currency, joined („1.200,00 € + 80,00 USD“); amounts in different currencies are never added up. */
export function sumByCurrency(entries: readonly MoneyAmount[], locale: string, fallback: string) {
  const sums = new Map<string, number>();
  for (const entry of entries) sums.set(entry.currency, (sums.get(entry.currency) ?? 0) + entry.amount);
  if (sums.size === 0) return formatMoney(0, fallback, locale);
  return [...sums].map(([code, amount]) => formatMoney(amount, code, locale)).join(" + ");
}

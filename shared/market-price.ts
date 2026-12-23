export type PriceRange = { min?: number; max?: number };

export function parsePriceRange(
  low: unknown,
  high: unknown,
): PriceRange | null {
  function dollars(raw: unknown) {
    if (raw === undefined || raw === "") return undefined;
    if (typeof raw !== "string" || !/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw))
      return NaN;
    return Number(raw.replace(/[$,]/g, ""));
  }
  const min = dollars(low);
  const max = dollars(high);
  if ([min, max].some((v) => v !== undefined && !Number.isSafeInteger(v)))
    return null;
  if (min !== undefined && max !== undefined && min > max) return null;
  return { min, max };
}

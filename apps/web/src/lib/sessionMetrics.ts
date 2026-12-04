export function formatSessionTps(value: number, locale: string, compact = false): string {
  const digits = compact && value >= 10 ? 0 : 1;
  return Number(value.toFixed(digits)).toLocaleString(locale, {
    minimumFractionDigits: compact ? 0 : 1,
    maximumFractionDigits: digits,
  });
}

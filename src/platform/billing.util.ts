// ========== Calcul de l'échéance d'une période de facturation (UTC) ==========
export function addPeriod(from: Date, period: 'MONTHLY' | 'YEARLY'): Date {
  const d = new Date(from);
  if (period === 'MONTHLY') d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
}

export function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 86_400_000);
}

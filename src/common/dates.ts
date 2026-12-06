import { BadRequestException } from '@nestjs/common';

// ========== Dates calendaires (colonnes @db.Date) : 'AAAA-MM-JJ' interprété en UTC ==========
export function parseDay(value: string, field = 'date'): Date {
  const d = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(d.getTime())) throw new BadRequestException({ code: 'BAD_DATE', message: `Date invalide : ${field}` });
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function today(): Date {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
}

export function addDaysUTC(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

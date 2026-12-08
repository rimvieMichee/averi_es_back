import { describe, expect, it } from 'vitest';
import { meetingPeriods, nextOccurrence } from './meeting-dates.js';

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const periods = (s: string) => Object.values(meetingPeriods(day(s))).map(iso);

describe('dates de réunion', () => {
  it('réunion du lundi : bilan de la semaine précédente, perspectives de la semaine en cours', () => {
    expect(periods('2026-12-14')).toEqual(['2026-12-07', '2026-12-11', '2026-12-14', '2026-12-18']);
  });
  it('réunion du vendredi : bilan de la semaine en cours, perspectives de la suivante', () => {
    expect(periods('2026-12-11')).toEqual(['2026-12-07', '2026-12-11', '2026-12-14', '2026-12-18']);
  });
  it('prochaine séance, aujourd\'hui compris', () => {
    expect(iso(nextOccurrence(2, day('2026-12-08')))).toBe('2026-12-08');
    expect(iso(nextOccurrence(1, day('2026-12-08')))).toBe('2026-12-14');
  });
});

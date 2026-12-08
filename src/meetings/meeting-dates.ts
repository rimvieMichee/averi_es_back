import { addDaysUTC } from '../common/dates.js';

// ========== Jour ISO : 1 = lundi ... 7 = dimanche ==========
export const isoWeekday = (d: Date) => ((d.getUTCDay() + 6) % 7) + 1;

// ========== Prochaine séance, aujourd'hui compris ==========
export const nextOccurrence = (weekday: number, from: Date) => addDaysUTC(from, (weekday - isoWeekday(from) + 7) % 7);

// ========== Périodes couvertes (lundi → vendredi) : début de semaine (lun-mer) = bilan de la semaine précédente ;
// fin de semaine (jeu-sam) = bilan de la semaine en cours. Les perspectives portent sur la semaine suivant le bilan. ==========
export function meetingPeriods(date: Date) {
  const monday = addDaysUTC(date, 1 - isoWeekday(date));
  const activityFrom = isoWeekday(date) >= 4 ? monday : addDaysUTC(monday, -7);
  return { activityFrom, activityTo: addDaysUTC(activityFrom, 4), planFrom: addDaysUTC(activityFrom, 7), planTo: addDaysUTC(activityFrom, 11) };
}

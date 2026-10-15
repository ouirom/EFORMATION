/**
 * Populations of the statistics (E6): the staff (« Collaborateurs ») and the
 * external participants (« Intervenants externes », role 'externe') are counted
 * apart. Every staff KPI, ranking, team view and staff report filters its people
 * through these helpers, so an external never inflates (or deflates) the
 * organization's numbers, and the rule lives in one place.
 */

/** Role of the external participants. */
export const EXTERNAL_ROLE = 'externe';

export type Population = 'staff' | 'externals' | 'all';

/** `<alias>.role` condition of a population, on a `users` row (users.role is NOT NULL). */
export function populationUserSql(population: Population, alias = 'u'): string {
  if (population === 'staff') return `${alias}.role <> '${EXTERNAL_ROLE}'`;
  if (population === 'externals') return `${alias}.role = '${EXTERNAL_ROLE}'`;
  return '1 = 1';
}

/** The `users` row (alias) is a staff member, not an external participant. */
export function staffUserSql(alias = 'u'): string {
  return populationUserSql('staff', alias);
}

/**
 * The user id held by another table (`enrollments.user_id`, `audit_logs.user_id`...)
 * is not an external participant. NULL ids (system actions) are kept.
 */
export function staffUserIdSql(column: string): string {
  return `NOT EXISTS (SELECT 1 FROM users xpop WHERE xpop.id = ${column} AND xpop.role = '${EXTERNAL_ROLE}')`;
}

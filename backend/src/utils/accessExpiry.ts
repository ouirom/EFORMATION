import { ApiError } from '../middleware/error.middleware';
import { db } from '../database/db-helpers';

/**
 * Time-limited access (users.access_expires_at, migration 047): used for
 * external participants. NULL = no limit. Compared in SQL with the database
 * clock -- like every other stored timestamp -- so it never depends on the app
 * server's time zone. `alias`: table alias of users in the query ('u'), if any.
 */
export function accessExpiredSql(alias = ''): string {
  const column = `${alias ? alias + '.' : ''}access_expires_at`;
  return `CASE WHEN ${column} IS NOT NULL AND ${column} <= ${db.now()} THEN 1 ELSE 0 END`;
}

/** Whether a row read with `accessExpiredSql() AS access_expired` is past its end date. */
export function isAccessExpired(row: { access_expired?: unknown; status?: string | null } | null | undefined): boolean {
  if (!row) return false;
  return row.status === 'expired' || Number(row.access_expired) === 1;
}

/** "12/10/2026" -- the stored timestamps are UTC wall-clock values. */
export function formatAccessDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/**
 * 401 ACCESS_EXPIRED: refused at sign-in (every path) and on any request made
 * with a session opened before the end date. The web app shows the message on
 * the external sign-in page.
 */
export function accessExpiredError(expiresAt?: Date | string | null): ApiError {
  const date = formatAccessDate(expiresAt);
  return new ApiError(
    date
      ? `Votre accès a expiré le ${date}. Contactez votre interlocuteur.`
      : 'Votre accès a expiré. Contactez votre interlocuteur.',
    401,
    'ACCESS_EXPIRED'
  );
}

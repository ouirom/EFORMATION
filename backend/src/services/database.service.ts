import { config } from '../config';
import { logger } from '../utils/logger';
import { getKnex, closeKnex } from '../database/knex';

// A control character that can never legitimately appear in this app's SQL
// text -- safe to use as a placeholder sentinel without risk of colliding
// with real query content.
const SENTINEL = '\u0001';

/**
 * Translates this app's `@paramName` placeholders into Knex's `:paramName`
 * named-binding syntax. `@@`-prefixed tokens are left untouched.
 */
function toKnexNamedParams(queryString: string): string {
  return queryString
    .replace(/@@(\w+)/g, `${SENTINEL}$1${SENTINEL}`)
    .replace(/@(\w+)/g, ':$1')
    .replace(new RegExp(`${SENTINEL}(\\w+)${SENTINEL}`, 'g'), '@@$1');
}

/** query()/execute() bound to one transaction (see DatabaseService.withTransaction). */
export interface DbExecutor {
  query<T = any>(queryString: string, params?: Record<string, any>): Promise<T[]>;
  execute(queryString: string, params?: Record<string, any>): Promise<{ rowsAffected: number; insertedId?: number }>;
}

export class DatabaseService {
  public static async initialize(): Promise<void> {
    // Knex manages its own pool lazily; run one cheap query so a bad
    // connection fails fast at boot.
    await getKnex().raw('select 1');
    logger.info(`Connected to PostgreSQL: ${config.database.server}/${config.database.database}`);
  }

  public static async query<T = any>(
    queryString: string,
    params?: Record<string, any>
  ): Promise<T[]> {
    const result = await getKnex().raw(toKnexNamedParams(queryString), params || {});
    return (result.rows ?? result) as T[];
  }

  public static async execute(
    queryString: string,
    params?: Record<string, any>
  ): Promise<{ rowsAffected: number; insertedId?: number }> {
    const result = await getKnex().raw(toKnexNamedParams(queryString), params || {});
    let insertedId: number | undefined;
    if (result.rows && result.rows[0]?.id !== undefined) {
      insertedId = result.rows[0].id;
    }
    return {
      rowsAffected: result.rowCount ?? 0,
      insertedId,
    };
  }

  /**
   * Runs `callback` in one transaction: everything it does through the given
   * `tx` (same query()/execute() contract as this class) is committed
   * together, or rolled back if it throws. Calls made through DatabaseService
   * itself inside the callback are NOT part of it.
   */
  public static async withTransaction<T>(callback: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return getKnex().transaction(async (trx) => {
      const raw = (queryString: string, params?: Record<string, any>) =>
        trx.raw(toKnexNamedParams(queryString), params || {});
      return callback({
        query: async <R = any>(queryString: string, params?: Record<string, any>) => {
          const result = await raw(queryString, params);
          return (result.rows ?? result) as R[];
        },
        execute: async (queryString: string, params?: Record<string, any>) => {
          const result = await raw(queryString, params);
          return { rowsAffected: result.rowCount ?? 0, insertedId: result.rows?.[0]?.id };
        },
      });
    });
  }

  public static async close(): Promise<void> {
    await closeKnex();
    logger.info('Database connection closed');
  }
}

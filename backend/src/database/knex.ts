import Knex from 'knex';
import { types as pgTypes } from 'pg';
import { config } from '../config';

// node-pg returns BIGINT/int8 columns (every id, tenant_id, and COUNT(*) result in
// this schema) as JS strings by default, to avoid silently losing precision above
// Number.MAX_SAFE_INTEGER. The whole app (frontend arithmetic like `total.reduce((a,b) => a+b)`,
// `===` comparisons, etc.) is written assuming that -- e.g. summing per-course
// enrollment counts silently string-concatenated ("1"+"0"+"1" -> "101") instead of
// adding. This app's ids/counts never approach that precision ceiling, so parsing
// bigint as a number is the correct, global fix (OID 20 = int8/bigint) rather than
// hunting down every call site that does arithmetic on a query result.
pgTypes.setTypeParser(20, (value: string) => parseInt(value, 10));

/**
 * Builds the Knex (PostgreSQL) connection config. Shared by the runtime
 * singleton below and by ../../knexfile.ts (the CLI-facing config for
 * `knex migrate:*`), so the two never drift apart.
 */
export function buildKnexConfig(): Knex.Knex.Config {
  const { server, database, port, user, password, ssl, pool } = config.database;

  return {
    client: 'pg',
    connection: {
      host: server,
      database,
      port: port || 5432,
      user,
      password,
      ssl: ssl ? { rejectUnauthorized: false } : false,
    },
    pool,
  };
}

let instance: Knex.Knex | null = null;

/** Lazily-created singleton Knex instance. */
export function getKnex(): Knex.Knex {
  if (!instance) {
    instance = Knex(buildKnexConfig());
  }
  return instance;
}

export async function closeKnex(): Promise<void> {
  if (instance) {
    await instance.destroy();
    instance = null;
  }
}

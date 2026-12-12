export type DateAddUnit = 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';

/**
 * PostgreSQL SQL text fragments for constructs that are awkward to repeat inline
 * (UTC now, date arithmetic, JSON access...). Every function returns a plain SQL
 * string to splice into a query built by `DatabaseService.query`/`.execute`.
 */
export const db = {
  /** Current UTC timestamp. */
  now(): string {
    return "(now() at time zone 'utc')";
  },

  /** Adds an interval to a date expression. `amountExpr` may be negative, a literal, or a bound param name (e.g. `-@days`). */
  dateAdd(unit: DateAddUnit, amountExpr: string, dateExpr: string): string {
    return `(${dateExpr} + (${amountExpr}) * interval '1 ${unit}')`;
  },

  /** Random row ordering (`ORDER BY random() LIMIT n`). */
  randomOrder(): string {
    return 'random()';
  },

  /** Extracts a JSON text field — `path` is the dot path without the leading `$.` (e.g. `'level'`). */
  jsonExtract(column: string, path: string): string {
    return `(${column}->>'${path}')`;
  },

  /** Membership test against a JSON array. */
  jsonArrayContains(column: string, path: string, valueExpr: string): string {
    return `(${valueExpr}::text IN (SELECT jsonb_array_elements_text((${column}->'${path}'))))`;
  },

  /** Seconds since the Unix epoch. */
  epochSeconds(expr: string): string {
    return `EXTRACT(EPOCH FROM ${expr})`;
  },

  /** Seconds elapsed from `a` to `b`. */
  diffSeconds(a: string, b: string): string {
    return `EXTRACT(EPOCH FROM (${b} - ${a}))`;
  },

  /** Whole days elapsed from `a` to `b`. */
  diffDays(a: string, b: string): string {
    return `EXTRACT(DAY FROM (${b} - ${a}))`;
  },

  /**
   * A boolean literal for inline use in a WHERE clause or SET/VALUES list
   * (e.g. `` `is_active = ${db.bool(true)}` ``) — pg's `boolean` type rejects
   * integer literals (`operator does not exist: boolean = integer`). Prefer binding
   * booleans as query params over this where the call site allows it — the
   * driver-level type binding handles that case for free; this helper is for
   * the literal-in-text cases (dynamically built WHERE/SET fragments) where a bound param isn't
   * practical.
   */
  bool(value: boolean): string {
    return value ? 'TRUE' : 'FALSE';
  },

  /**
   * Reads a JSON/JSONB column value from a result row. node-pg already deserializes
   * jsonb into objects, but text columns holding JSON still come back as strings.
   */
  parseJsonColumn<T = any>(value: unknown): T | null {
    if (value === null || value === undefined) return null;
    return typeof value === 'string' ? JSON.parse(value) : (value as T);
  },
};

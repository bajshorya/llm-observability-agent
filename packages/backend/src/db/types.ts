/**
 * The database handle's type, without the database.
 *
 * `client.ts` opens (and migrates) the database as an import side effect, so
 * code that only needs to NAME the handle's type must not import it. Modules
 * that take the handle as a parameter (`classification/evidence.ts`, which the
 * dashboard calls with its own read-only connection) import this instead.
 * Type-only imports: this file emits nothing at runtime.
 */

import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type * as schema from "./schema";

export type Db = BetterSQLite3Database<typeof schema>;

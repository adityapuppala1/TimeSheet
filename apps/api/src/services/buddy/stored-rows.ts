/** Several tables in one written query, each row given back in the shape Prisma would give it. For the questions a busy chat asks all the time:
 *  one query costs the server about as much as any other, whatever it brings. */
import { Prisma } from "@prisma/client";

type Select = Readonly<Record<string, true>>;
/** The columns of `select` from the table that goes by this name in the query, each under a name of its own. The names come from the code, never from outside. */
export const columnsOf = (table: string, select: Select): Prisma.Sql => Prisma.raw(Object.keys(select).map((column) => `${table}.\`${column}\` AS ${table}_${column}`).join(", "));
/** Those columns of one row. The database has no true and false: a column that is one has to be turned into it by whoever asks. */
export const rowOf = <T>(row: Readonly<Record<string, unknown>>, table: string, select: Select): T => Object.fromEntries(Object.keys(select).map((column) => [column, row[`${table}_${column}`]])) as T;

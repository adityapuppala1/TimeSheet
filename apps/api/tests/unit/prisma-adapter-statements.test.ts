/** utils/prisma-adapter.ts: prepared statements are kept, and together they stay below what a database allows by default. */
import { describe, expect, it } from "vitest";
import { MAX_CACHED_CLIENTS } from "../../src/config/prisma.js";
import { mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";

/** max_prepared_stmt_count of MySQL and MariaDB, for all connections of the server together. */
const DATABASE_ALLOWS = 16_382;
const keptBy = (pool: number) => mysqlConnectionConfig(`mysql://u:p@db/x?connection_limit=${pool}`).prepareCacheLength! * pool;

it.each([
  [5, 25],
  [20, 100],
  [60, 100]
])("a pool of %i connections keeps %i statements for each", (pool, each) => {
  expect(mysqlConnectionConfig(`mysql://u:p@db/x?connection_limit=${pool}`).prepareCacheLength).toBe(each);
});
it("two API servers with as many open workspaces as they hold stay below the limit, and so does the largest single pool", () => {
  expect(2 * MAX_CACHED_CLIENTS * keptBy(5)).toBeLessThan(DATABASE_ALLOWS);
  expect(keptBy(100)).toBeLessThan(DATABASE_ALLOWS);
});

describe("how long a new connection may take", () => {
  it("five seconds, not the one second of the driver, unless the address says something else", () => {
    expect(mysqlConnectionConfig("mysql://u:p@localhost/db").connectTimeout).toBe(5_000);
    expect(mysqlConnectionConfig("mysql://u:p@localhost/db?connect_timeout=2").connectTimeout).toBe(2_000);
  });
});

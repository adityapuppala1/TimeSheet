/** Parts a test takes out of the plan, for the doors nobody signs in at. Empty it after the test. */
export const leftOutOfPlan = new Set<string>();

/** For tests about something else that go through requireAuth or loadRequestUser with a small fake database: no module is off
 *  for any role, and nothing is read to find that out. The guard itself is tested in tests/unit/module-access.test.ts. */
export function openModules(actual: object): object {
  const real = actual as { moduleOff: (key: string) => Error };
  const everything = async (_role: string, held: string[]) => ({ permissions: held, deniedModules: [] });
  return {
    ...actual,
    accessOf: everything,
    checkModuleAccess: async (_req: unknown, role: string, held: string[]) => everything(role, held),
    roleHasModule: async () => true,
    moduleLostForRun: async () => null,
    isSubModuleAllowed: async (key: string) => !leftOutOfPlan.has(key),
    assertInPlan: async (key: string) => {
      if (leftOutOfPlan.has(key)) throw Object.assign(real.moduleOff(key), { code: "MODULE_NOT_IN_PLAN" });
    }
  };
}

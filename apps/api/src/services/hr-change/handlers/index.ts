/**
 * WHERE PRODUCTION HR CHANGE HANDLERS REGISTER (plan 1b decision D1). app.ts imports this file once,
 * for its side effect, so every handler is registered before the first request.
 *
 * Each phase adds one import here, of a module that registers its handler at load through
 * services/hr-change/registry.ts (never a registerHrChangeHandler call in this file). ES modules load
 * once per process, so a second import of this file registers nothing twice.
 *   - phase 2: PROFILE_SENSITIVE (services/hr-profile/profile-change.handler.ts)
 *   - later: DOCUMENT_PURGE in 3, PROBATION_EXTEND / PROBATION_TERMINATE in 5, NOTICE_WAIVE /
 *     LWD_CHANGE / FNF_SIGNOFF in 6, PAYROLL_REOPEN in 7.
 * Tests register handlers themselves after resetHrChangeHandlersForTests(); the test-only handler
 * (tests/helpers/hr-test-handler.ts) must never be imported from here.
 */
import "../../hr-profile/profile-change.handler.js";

/**
 * WHERE PRODUCTION HR CHANGE HANDLERS REGISTER (plan 1b decision D1). app.ts imports this file once,
 * for its side effect, so every handler is registered before the first request.
 *
 * Each phase adds one import here, of a module that registers its handler at load through
 * services/hr-change/registry.ts (never a registerHrChangeHandler call in this file). ES modules load
 * once per process, so a second import of this file registers nothing twice.
 *   - phase 2: PROFILE_SENSITIVE (services/hr-profile/profile-change.handler.ts)
 *   - phase 3a: DOCUMENT_PURGE (services/hr-documents/document-purge.handler.ts)
 *   - phase 5: PROBATION_EXTEND (services/hr-probation/probation-extend.handler.ts)
 *   - later: PROBATION_TERMINATE moved to 6 (plan 5 D10: it creates an HrExit, the offboarding module's), with
 *     NOTICE_WAIVE / LWD_CHANGE / FNF_SIGNOFF in 6, PAYROLL_REOPEN in 7.
 * Tests register handlers themselves after resetHrChangeHandlersForTests(); the test-only handler
 * (tests/helpers/hr-test-handler.ts) must never be imported from here.
 */
import "../../hr-profile/profile-change.handler.js";
import "../../hr-documents/document-purge.handler.js";
import "../../hr-probation/probation-extend.handler.js";

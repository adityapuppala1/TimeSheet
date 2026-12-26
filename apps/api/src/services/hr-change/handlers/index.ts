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
 *   - phase 6: EXIT_INITIATE, NOTICE_WAIVE, LWD_CHANGE and FNF_SIGNOFF (services/hr-offboarding/exit-handlers.ts, which
 *     also imports PROBATION_TERMINATE's services/hr-probation/probation-terminate.handler.ts; plan 5 D10), and
 *     RETENTION_ERASE (services/hr-retention/retention-erase.handler.ts). Both modules are Task 1 stubs that register
 *     nothing until Tasks 3 and 5 fill them.
 *   - phase 7: PAYROLL_REOPEN (services/hr-payroll/payroll-reopen.handler.ts), the first workspace-scope handler
 *     (plan 7 D5). A Task 1 stub whose apply refuses until Task 3 fills it; no route creates one before then.
 *   - programme phase 5: JOINING_DETAILS (services/hr-joining/details-change.handler.ts)
 *   - programme phase 8: PAY_RECORD (services/hr-pay/record-change.handler.ts) and PAY_ROUND (services/hr-pay/round.handler.ts)
 *   - HR document changes: DOCUMENT_CHANGE (services/hr-documents/document-change.handler.ts)
 * Tests register handlers themselves after resetHrChangeHandlersForTests(); the test-only handler
 * (tests/helpers/hr-test-handler.ts) must never be imported from here.
 */
import "../../hr-profile/profile-change.handler.js";
import "../../hr-documents/document-purge.handler.js";
import "../../hr-documents/document-change.handler.js";
import "../../hr-probation/probation-extend.handler.js";
import "../../hr-offboarding/exit-handlers.js";
import "../../hr-retention/retention-erase.handler.js";
import "../../hr-payroll/payroll-reopen.handler.js";
import "../../hr-joining/details-change.handler.js";
import "../../hr-pay/record-change.handler.js";
import "../../hr-pay/round.handler.js";

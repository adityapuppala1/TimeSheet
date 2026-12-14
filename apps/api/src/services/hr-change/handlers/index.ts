/**
 * WHERE PRODUCTION HR CHANGE HANDLERS REGISTER (plan 1b decision D1). app.ts imports this file once,
 * for its side effect, so every handler is registered before the first request.
 *
 * Empty in phase 1b on purpose: every real kind belongs to a later phase (PROFILE_SENSITIVE in
 * phase 2, DOCUMENT_PURGE in 3, PROBATION_EXTEND / PROBATION_TERMINATE in 5, NOTICE_WAIVE /
 * LWD_CHANGE / FNF_SIGNOFF in 6, PAYROLL_REOPEN in 7). Each phase adds one import here, of a module
 * that registers its handler at load through services/hr-change/registry.ts. Tests register the
 * test-only handler themselves (tests/helpers/hr-test-handler.ts) and must not import it from here.
 */
export {};

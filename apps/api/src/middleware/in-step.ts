/**
 * While Buddy Chat is busy, requests that come in during the same few milliseconds go on in the same moment. Nothing is kept and nothing is
 * shared between people: each of them is still asked about with the same calls, after their request arrived.
 *
 * WHY: a message in a group makes every open window of it ask at once. Prisma puts lookups by id (findUnique) that are made in the same
 * moment into one query, so ten requests that go on together read their ten sessions, accounts, chats and memberships with four queries
 * instead of forty. A lookup by itself costs the server about seven times as much of its processor.
 *
 * With few requests nobody waits. For Buddy Chat's addresses only: everything else is asked one by one.
 */
import type { RequestHandler } from "express";

/** A small part of the 300 ms in which a message should arrive. */
const STEP_MS = 50;
/** Requests in one second from which on it is worth waiting. Below it a step would hold one request, or two. */
const BUSY = 100;

let step: Promise<void> | null = null;
let second = { began: 0, requests: 0 };
let busyUntil = 0;

function isBusy(now: number): boolean {
  if (now - second.began >= 1_000) second = { began: now, requests: 0 };
  second.requests += 1;
  if (second.requests >= BUSY) busyUntil = now + 2_000;
  return now < busyUntil;
}

export const inStep: RequestHandler = (_req, _res, next) => {
  if (!isBusy(performance.now())) return next();
  step ??= new Promise((resolve) => {
    setTimeout(() => {
      step = null;
      resolve();
    }, STEP_MS);
  });
  // `then` keeps this request's own workspace (config/tenant-context.ts): each goes on in the context it came with.
  step.then(() => next(), next);
};

/**
 * HRMS 1b (Task 6 review): `GET /email-templates/:key/log` returned each EmailLog row whole, payload
 * (the rendered HTML) included. For an `hr.*` template that body names the person an HR change is
 * about and the field being changed: HR-confidential, and a super admin who is not in HR has no
 * business reading it off the delivery log. The row (who, when, status, error) still comes back so
 * delivery can be diagnosed; only the body is withheld. Other templates are unchanged.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: "sa-1", role: "SUPER_ADMIN", permissions: [] } as never;
      next();
    }
  };
});
vi.mock("../../src/config/prisma.js", () => ({
  prisma: { emailLog: { findMany: vi.fn(async () => rows.list.map((r) => ({ ...r }))) } }
}));

const { emailTemplatesRouter } = await import("../../src/controllers/email-templates.controller.js");
const app = express();
app.use(express.json());
app.use("/email-templates", emailTemplatesRouter);
app.use((err: { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err.statusCode ?? 500).json({});
});

const row = (template: string) => ({ id: "log-1", to: "a@acme.test", subject: "S", template, status: "SENT", payload: { html: "<p>Sam Subject: Bank account number</p>" } });

beforeEach(() => {
  rows.list = [];
});

describe("GET /email-templates/:key/log", () => {
  it("withholds the rendered body of an hr.* template's sends but keeps the row", async () => {
    rows.list = [row("hr.change_requested")];
    const res = await request(app).get("/email-templates/hr.change_requested/log");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id: "log-1", to: "a@acme.test", status: "SENT", template: "hr.change_requested" });
    expect(res.body[0]).not.toHaveProperty("payload");
    expect(JSON.stringify(res.body)).not.toContain("Bank account number");
  });

  it("still returns the body for a non-HR template", async () => {
    rows.list = [row("welcome")];
    const res = await request(app).get("/email-templates/welcome/log");
    expect(res.status).toBe(200);
    expect(res.body[0].payload).toEqual({ html: "<p>Sam Subject: Bank account number</p>" });
  });

  it("hr.change_notice is not a template key any more: 404", async () => {
    const res = await request(app).get("/email-templates/hr.change_notice/log");
    expect(res.status).toBe(404);
  });
});

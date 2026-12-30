// @vitest-environment jsdom
/** Which links of a message get a card, and the texts of "Make a ticket". */
import { describe, expect, it } from "vitest";
import { dueText } from "../../src/lib/buddy/format";
import { itemLinks, itemOf } from "../../src/lib/buddy/item-links";
import { descriptionOf, fits, linkMessage, messagePath, plainText } from "../../src/lib/buddy/ticket-from-message";

const HERE = "https://acme.example.test";
const [A, B, C, D] = [1, 2, 3, 4].map((n) => `9d1c2b3a-1111-4222-8333-00000000000${n}`);
const ticket = (id: string) => `${HERE}/app/tickets?open=${id}`;
const kinds = (html: string) => itemLinks(html, HERE).map((l) => `${l.kind} ${l.id}`);

describe("the link to an item", () => {
  it("is a ticket, a project or a sprint of this workspace, and leads where it says", () => {
    expect(itemOf(ticket(A), HERE)).toEqual({ kind: "ticket", id: A, path: `/app/tickets?open=${A}` });
    expect(itemOf(`${HERE}/app/tickets?project=${A}`, HERE)).toEqual({ kind: "project", id: A, path: `/app/tickets?project=${A}` });
    expect(itemOf(`${HERE}/app/sprints?project=${A}&sprint=${B}`, HERE)).toEqual({ kind: "sprint", id: B, path: `/app/sprints?project=${A}&sprint=${B}` });
  });
  it("is nothing with another address, path, parameter or id", () => {
    for (const no of [
      `https://evil.test/app/tickets?open=${A}`,
      `http://acme.example.test/app/tickets?open=${A}`,
      `${HERE}.evil.test/app/tickets?open=${A}`,
      `${HERE}:444/app/tickets?open=${A}`,
      `https://acme.example.test@evil.test/app/tickets?open=${A}`,
      `https://user:pass@acme.example.test/app/tickets?open=${A}`,
      `/app/tickets?open=${A}`,
      `//acme.example.test/app/tickets?open=${A}`,
      `${HERE}/app/tickets/?open=${A}`,
      `${HERE}/app/../app/tickets?open=${A}`,
      `${HERE}/app/%74ickets?open=${A}`,
      `${HERE}/app/tickets?open=${A}&open=${B}`,
      `${HERE}/app/tickets?open=${A}&status=OPEN`,
      `${HERE}/app/tickets?open=${A}#x`,
      `${HERE}/app/tickets?open=${A.toUpperCase()}`,
      `${HERE}/app/tickets?open=12`,
      `${HERE}/app/tickets?open=${"-".repeat(36)}`,
      `${HERE}/app/tickets`,
      `${HERE}/app/sprints?sprint=${A}`,
      `${HERE}/app/projects?open=${A}`,
      `${HERE}/app/people/${A}`,
      `${HERE}/app/payslips?open=${A}`,
      `${HERE}/app/timesheets?open=${A}`,
      `javascript:alert("${HERE}/app/tickets?open=${A}")`
    ]) expect(itemOf(no, HERE), no).toBeNull();
  });
  it("is found as a link and written out, in order, each once, three at the most", () => {
    expect(kinds(`<p>see ${ticket(A)}. And <a href="${ticket(B)}">that one</a> (${ticket(A)})</p>`)).toEqual([`ticket ${A}`, `ticket ${B}`]);
    expect(kinds(`<p>${[A, B, C, D].map(ticket).join(" ")}</p>`)).toEqual([A, B, C].map((id) => `ticket ${id}`));
    expect(kinds(`<p><a href="${HERE}/app/sprints?project=${A}&amp;sprint=${B}">x</a></p>`)).toEqual([`sprint ${B}`]);
  });
  it("counts where the link leads, not what it says, and not in code", () => {
    expect(kinds(`<p><a href="https://evil.test/">${ticket(A)}</a></p>`)).toEqual([]);
    expect(kinds(`<pre><code>${ticket(A)}</code></pre><p><code>${ticket(B)}</code></p>`)).toEqual([]);
    expect(itemLinks(null, HERE)).toEqual([]);
  });
});

describe("the texts of a ticket from a message", () => {
  const at = { chatId: 42, seq: 7, threadSeq: null };
  it("the message as plain text, a line for each paragraph", () => {
    expect(plainText("<p>The page is <strong>blank</strong></p><p>after sign-in<br>on a phone</p><ul><li><p>one</p></li><li><p>two</p></li></ul>")).toBe("The page is blank\nafter sign-in\non a phone\none\ntwo");
    expect(plainText(null)).toBe("");
  });
  it("the description ends with the link back, and typed text is never markup", () => {
    const made = descriptionOf('<img src=x onerror="alert(1)">\n\nTom & Co', at, HERE);
    expect(made).toBe(`<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p><p>Tom &amp; Co</p><p>From a chat: <a href="${HERE}/app/chat/42?message=7">${HERE}/app/chat/42?message=7</a></p>`);
    expect(descriptionOf("", { ...at, threadSeq: 3 }, HERE)).toContain(`${HERE}/app/chat/42?thread=3&amp;message=7`);
    expect(messagePath({ ...at, threadSeq: 3 })).toBe("/app/chat/42?thread=3&message=7");
    expect(fits("x".repeat(19_000))).toBe(true);
    expect(fits("&".repeat(5_000))).toBe(false);
  });
  it("the message in the chat holds the link and nothing of the ticket, and is itself a link with a card", () => {
    expect(linkMessage(A, HERE)).toBe(`<p><a href="${ticket(A)}">${ticket(A)}</a></p>`);
    expect(kinds(linkMessage(A, HERE))).toEqual([`ticket ${A}`]);
  });
});

it("says when a ticket is due", () => {
  const now = new Date(2026, 11, 28, 12);
  const on = (y: number, m: number, d: number) => dueText(new Date(y, m, d, 9).toISOString(), now);
  expect(on(2026, 11, 28)).toBe("due today");
  expect(on(2026, 11, 29)).toBe("due tomorrow");
  expect(on(2026, 11, 27)).toBe("was due yesterday");
  expect(on(2027, 0, 1)).toBe(`due ${new Date(2027, 0, 1).toLocaleDateString(undefined, { weekday: "long" })}`);
  expect(on(2026, 11, 1)).toMatch(/^was due .*1/);
  expect(on(2027, 1, 20)).toMatch(/^due .*2027/);
});

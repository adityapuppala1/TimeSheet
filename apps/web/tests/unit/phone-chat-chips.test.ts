import { describe, expect, it } from "vitest";
import type { BuddyChatSummary } from "@timesheet/shared";
import { chatsFor } from "../../src/components/phone/chat/chat-chips";

const chat = (id: number, kind: "DIRECT" | "GROUP", unread: number) => ({ id, kind, unread }) as BuddyChatSummary;
const chats = [chat(1, "DIRECT", 2), chat(2, "GROUP", 0), chat(3, "GROUP", 1)];
const ids = (list: BuddyChatSummary[]) => list.map((c) => c.id);

describe("the chips over the list of chats", () => {
  it("narrow the list by what each chat is", () => {
    expect(ids(chatsFor(chats, "all"))).toEqual([1, 2, 3]);
    expect(ids(chatsFor(chats, "unread"))).toEqual([1, 3]);
    expect(ids(chatsFor(chats, "groups"))).toEqual([2, 3]);
    expect(ids(chatsFor(chats, "direct"))).toEqual([1]);
  });
});

/** Every Ask AI and MCP tool belongs to a module of the access catalogue, or is open with a reason. */
import { ACCESS_LEAVES } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { AI_CHAT_ACTIONS } from "../../src/services/ai-chat-actions.js";
import { canUseTool } from "../../src/services/ai-chat-guardrails.js";
import { AI_CHAT_TOOLS } from "../../src/services/ai-chat-tools.js";
import { MCP_TOOLS } from "../../src/services/mcp-tools.js";
import { isToolModuleOpen, OPEN_TOOLS, TOOL_MODULES } from "../../src/services/module-access-tools.js";

const chat = [...AI_CHAT_TOOLS, ...AI_CHAT_ACTIONS];
const names = [...new Set([...chat.map((t) => t.name), ...MCP_TOOLS.map((t) => t.name)])];

describe("tools and modules", () => {
  it("places every tool, and no tool that is gone", () => {
    expect(names.filter((n) => !(n in TOOL_MODULES) && !(n in OPEN_TOOLS))).toEqual([]);
    expect([...Object.keys(TOOL_MODULES), ...Object.keys(OPEN_TOOLS)].filter((n) => !names.includes(n))).toEqual([]);
  });
  it("names real sub-modules", () => {
    const leaves = new Set(ACCESS_LEAVES.map((e) => e.key));
    expect(Object.values(TOOL_MODULES).flat().filter((k) => !leaves.has(k))).toEqual([]);
  });
  it("keeps 'super admins only' true", () => {
    const claimed = Object.keys(OPEN_TOOLS).filter((n) => OPEN_TOOLS[n].startsWith("Offered to super admins only"));
    expect(chat.filter((t) => claimed.includes(t.name) && !t.access?.superAdminOnly).map((t) => t.name)).toEqual([]);
  });
  it("closes a tool with its module, in the list and when called", () => {
    const actor = { id: "u", role: "MANAGER", permissions: ["tickets:view", "reports:view"], deniedModules: ["tickets.items", "timesheets.log"] };
    const tool = (name: string) => chat.find((t) => t.name === name)!;
    expect(canUseTool(tool("search_tickets"), actor)).toBe(false);
    expect(canUseTool(tool("search_tickets"), { ...actor, deniedModules: [] })).toBe(true);
    expect(isToolModuleOpen("timesheet_stats", actor)).toBe(true);
    expect(isToolModuleOpen("somebody_new", actor)).toBe(false);
    expect(isToolModuleOpen("somebody_new", {})).toBe(true);
  });
});

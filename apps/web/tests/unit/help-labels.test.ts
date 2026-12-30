/**
 * Help articles name buttons, menu entries and pages word for word, and Ask AI repeats them. This fails when a named label or
 * route is no longer in the screen it belongs to, or no longer in the article.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HELP_ARTICLES } from "@timesheet/shared";

const root = join(__dirname, "../../../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const web = (...files: string[]) => files.map((f) => read(`apps/web/src/${f}`)).join("\n");

const SIDEBAR = "components/Sidebar.tsx";
const chat = (...files: string[]) => files.map((f) => `components/buddy/${f}.tsx`);
const SETTINGS = ["pages/settings/BuddyChatSettingsCard.tsx", "lib/buddy-settings.ts"];
const LIMITS = "../../../packages/shared/src";

/** Article id, the screen's files, and the words the article takes from them. */
const LABELS: [string, string[], string[]][] = [
  ["buddy-start-chat", [SIDEBAR, ...chat("NewChatSheet", "GroupStart", "details/GroupRights", "PeoplePicker", "ChatList", "BuddyShell")], ["A department", "A project", "New colleagues", "Choose by name", "Who can add people", "Buddy Chat", "Buddy Chat window", "New chat or group", "Find a colleague by name", "Start chat", "Group name", "Who can send messages", "Create group"]],
  ["buddy-buddies", ["pages/BuddyPeople.tsx", ...chat("ChatList")], ["Buddies and requests", "Find a colleague", "Send request", "Requests to you", "Accept", "Decline", "Requests you sent", "Withdraw", "My buddies", "Message", "Remove", "Block", "Unblock", "Blocked"]],
  ["buddy-group", chat("Conversation", "DetailsPanel", "details/GroupDialogs", "details/GroupRights", "details/GroupPicture", "details/MemberList", "details/LeaveGroup"), ["Who can add people", "Owners only", "Owners and admins", "Everyone in the group", "Picture", "Choose a picture", "Remove picture", "Details", "Edit", "Add people", "Let them read the earlier messages that you can see", "Make admin", "Make owner", "Make member", "Remove from group", "Leave group", "Archive group", "Reopen group"]],
  ["buddy-write", chat("Composer"), ["Send", "Text style", "Bold", "Italic", "Strike through", "Numbered list", "Checklist", "Quote", "Code", "Link", "Emoji", "Stickers", "Mention someone", "everyone"]],
  ["buddy-stickers", chat("Composer", "MessageToolbar"), ["Stickers", "Reply"]],
  ["buddy-status", [...chat("ChatList", "Conversation", "NotificationChoices"), "lib/buddy/status.ts"], ["Online", "Away", "On leave", "Shift ended", "Details", "Notifications and privacy", "Hide my status"]],
  ["buddy-hide-read", chat("ChatList", "NotificationChoices"), ["Notifications and privacy", "What others see of you", "Hide what I have read"]],
  ["buddy-react-reply", chat("MessageToolbar", "ThreadPanel"), ["More", "Add a reaction", "Reply", "Reply in thread", "Close the thread", "Who reacted", "Who has read it"]],
  ["buddy-edit-delete", chat("MessageToolbar", "Composer", "DeleteMessage", "MessageRow"), ["Edit", "Save changes", "Delete", "Delete message", "Edited"]],
  ["buddy-search", chat("ChatList", "Conversation", "SearchPanel", "PersonFilter"), ["Search messages", "Search in this chat", "Words to find", "Where", "From", "When", "Has a file", "Has a link", "Search older messages", "Find a chat by name"]],
  ["buddy-files", chat("Composer", "files/PendingSends"), ["Add a file", "Send the rest", "Delete"]],
  ["buddy-library", chat("Conversation", "files/LibraryPanel", "MessageToolbar", "files/ForwardDialog"), ["Library: pictures, videos, files and links", "Media", "Files", "Links", "Pinned", "Show in chat", "Pin", "Unpin", "Forward"]],
  ["buddy-mute", chat("ChatList", "details/MySettings", "NotificationChoices"), ["Notifications and privacy", "Mute", "Favourite", "Short notices", "Show the message in a notice", "Outside my working hours", "Email about missed mentions"]],
  ["buddy-report", chat("MessageToolbar", "ReportMessage"), ["Report", "Reason", "Send report"]],
  ["buddy-review-reports", ["pages/BuddySafety.tsx", ...chat("ChatList"), ...SETTINGS], ["Reported messages", "Open reported messages", "Waiting", "Open this report", "Ask for the name", "Show the name", "Nothing wrong", "Dealt with elsewhere", "Remove the message", "Remove for everybody", "Pass to HR as a case", "Extra reviewers"]],
  ["buddy-ticket", chat("MessageToolbar", "cards/MakeTicketSheet"), ["Make a ticket", "Assign to", "Post a link to the ticket in the chat", "Create ticket"]],
  ["buddy-cards", SETTINGS, ["Show cards for TimeSphere links"]],
  ["buddy-ai-summary", chat("Timeline", "ai/SummaryPanel"), ["New messages", "Summarise what I missed"]],
  ["buddy-ai-improve", chat("ai/ImproveText"), ["Improve my text with AI", "Shorter", "Clearer", "More polite", "Undo"]],
  ["buddy-ai-translate", [...chat("MessageToolbar", "ai/Translation"), `${LIMITS}/buddy-ai.ts`], ["Translate", "English", "Hindi", "Tamil", "Telugu", "Spanish", "French"]],
  ["buddy-setup", [...SETTINGS, "pages/WorkspaceSettings.tsx"], ["Buddy Chat", "General", "Review and save", "Save changes"]],
  ["buddy-settings", SETTINGS, ["Who can message whom", "Who can create groups", "Largest group", "Edit a message", "Delete a message", "Read receipts", "Online status", "Stickers", "Extra reviewers", "Blocked words", "Messages per person each minute", "Blocked sites", "Outside working hours", "Show message text in notifications", "Load the latest"]],
  ["buddy-files-setup", SETTINGS, ["Files and links", "File sharing", "Largest file", "Pictures", "Videos", "Documents", "ZIP archives", "Documents with macros", "File rules", "Virus scanner"]],
  ["buddy-ai-setup", SETTINGS, ["AI help", "Summarise what I missed", "Improve my text", "Translate a message", "Draft a ticket from a discussion"]],
  ["buddy-retention", SETTINGS, ["Privacy and records", "Keep messages for", "30 days", "90 days", "1 year", "3 years", "Forever", "I understand that this can't be undone"]],
  ["buddy-dashboard", [...SETTINGS, ...chat("dashboard/UsageAndHealth", "dashboard/Figures", "dashboard/FilesHealth", "dashboard/Status")], ["Usage and health", "What to do", "Use", "Health", "Storage", "Files", "Alerts", "Storage alert at"]],
  ["hr-my-benefits", [SIDEBAR, "pages/MyBenefits.tsx", "components/benefits/BenefitParts.tsx", "components/benefits/IncludeBenefits.tsx", "components/benefits/ChooseSheet.tsx"], ["My benefits", "My family", "Choose", "Send to HR", "Something changed"]],
  ["hr-run-benefits", ["pages/PeopleBenefits.tsx", "components/benefits/PlansTab.tsx", "components/benefits/WindowsTab.tsx"], ["Plans", "New plan", "Yearly windows", "New window", "Choices", "Needs attention", "Insurer files"]],
  ["hr-learn", [SIDEBAR, "pages/MyLearning.tsx", "pages/LearningCourse.tsx", "components/learning/LearnParts.tsx", "components/learning/LessonView.tsx", "components/learning/QuizView.tsx"], ["Learn", "My courses", "Catalogue", "Certificates", "Mark as done", "Finish the quiz", "Start"]],
  ["hr-learning-write", ["pages/PeopleLearning.tsx", "pages/PeopleLearningCourse.tsx"], ["Publish", "Questions", "Paths", "Results"]],
  ["hr-my-salary", [SIDEBAR, "pages/MySalary.tsx", "pages/PeopleSalaryResult.tsx"], ["My salary", "Open"]],
  ["hr-salary-setup", [SIDEBAR, "pages/PeopleSalarySetup.tsx", "components/salary/HrSalarySettings.tsx", "components/salary/SetupEntryForm.tsx"], ["Salary set-up", "Send for approval", "Approve chosen", "Reject chosen", "People can see their own results", "Show everybody's entries"]],
  ["hr-salary-run", [SIDEBAR, "pages/PeopleSalaryRun.tsx", "pages/PeopleSalary.tsx"], ["Salary runs", "Start run", "Work out", "In the way", "Send for approval", "Record payment"]],
  ["hr-salary-approve", [SIDEBAR, "pages/PeopleSalary.tsx", "pages/PeopleSalaryRun.tsx", "components/salary/RunConfirm.tsx"], ["Salary runs", "Open", "Approve…", "I have checked the totals and the changes", "Approve these figures", "Send back"]],
  ["hr-salary-changes", ["pages/PeopleSalary.tsx"], ["Loans and payments", "Corrections"]],
  ["hr-salary-settlement", [SIDEBAR, "pages/PeopleSalary.tsx", "components/salary/leaving/SettlementList.tsx", "components/salary/leaving/ExitSettlementCard.tsx", "components/salary/leaving/SettlementDecisions.tsx", "components/salary/leaving/SettlementPage.tsx", "components/salary/leaving/SettlementSheets.tsx"], ["Salary runs", "Final settlements", "Start settlement", "Start the final settlement", "Enter decisions", "Save decisions", "Work out", "In the way", "Send for approval", "Approve…", "I have checked the amounts and the decisions", "Approve these figures", "Record payment"]],
  ["hr-salary-bonus", [SIDEBAR, "pages/PeopleSalary.tsx", "components/salary/leaving/BonusList.tsx", "components/salary/leaving/BonusSheets.tsx", "components/salary/leaving/BonusPage.tsx", "components/salary/leaving/BonusPeople.tsx"], ["Salary runs", "Statutory bonus", "Start year", "Enter decisions", "Save decisions", "Treat differently", "Work out again", "Send for approval", "Approve…", "Approve these figures", "Send back"]],
  ["hr-salary-year", [SIDEBAR, "pages/PeopleSalary.tsx", "components/salary/leaving/YearList.tsx"], ["Salary runs", "Year figures", "Tax year", "Open"]],
  ["hr-expense-pay", ["pages/Expenses.tsx"], ["Create batch", "With the salary of a month", "By hand, in your bank", "Download CSV", "Mark as paid", "Cancel batch"]]
];

const panels = (...files: string[]) => files.map((f) => `components/buddy/private/${f}.tsx`);
/** Private chat, the same way. The server's steps were built before its screens: until the folder is there, there is nothing to compare with. */
const PRIVATE_LABELS: [string, string[], string[]][] = [
  ["buddy-private-about", chat("ChatList"), ["New private chat"]],
  ["buddy-private-setup", [...panels("SetUp", "PickPerson", "PrivateList", "PrivateGate"), ...chat("ChatList")], ["New private chat", "Private chats", "What it can't do", "Set up on this device", "Set up anyway", "Start chat", "Remember me", "Home Screen"]],
  ["buddy-private-devices", [...panels("Join", "Devices", "StartAgain", "SetUp"), "pages/Profile.tsx"], ["They match", "They don't match", "Private chat devices", "Show my devices", "Remove device", "Start again"]],
  ["buddy-private-numbers", panels("CompareNumbers", "ChangedWarning", "PrivateChat", "SecurityPanel"), ["Compare", "Details", "Compare security numbers", "They match", "They don't match", "Check before you write", "Go on without comparing"]],
  ["buddy-private-write", panels("TextBox", "MessageMenu", "PrivateTimeline"), ["Send", "More", "Reply", "Delete for both", "Sent", "It isn't certain that this was sent", "Try again", "Remove here", "This message couldn't be opened here"]],
  ["buddy-private-history", panels("PrivateGate", "StateLines"), ["Private chat is open in another tab", "Use it here", "Remember me"]],
  ["buddy-private-report", panels("MessageMenu", "ReportPrivate"), ["More", "Report", "Reason", "Send report"]],
  ["buddy-private-server", panels("PrivateChat"), ["Details"]],
  ["buddy-private-risks", panels("PrivateChat"), ["Details"]],
  ["buddy-private-switch-on", SETTINGS, ["Privacy and records", "Allow Private chat", "Switch on", "Review and save", "Save changes"]],
  ["buddy-private-records", SETTINGS, ["Privacy and records"]]
];
const PRIVATE_SCREENS = existsSync(join(root, "apps/web/src/components/buddy/private"));

const textOf = (id: string) => {
  const a = HELP_ARTICLES.find((x) => x.id === id);
  return a ? [a.title, a.where, a.when, ...a.steps, a.notes ?? ""].join("\n") : "";
};

describe("help articles name what the screens show", () => {
  it.each(PRIVATE_SCREENS ? [...LABELS, ...PRIVATE_LABELS] : LABELS)("%s", (id, files, labels) => {
    const source = web(...files);
    const article = textOf(id);
    expect(article, `no article ${id}`).not.toBe("");
    for (const label of labels) {
      expect(article, `${id} no longer names "${label}"`).toContain(label);
      expect(source, `"${label}" is not on the screen any more (${id})`).toContain(label);
    }
  });

  it("every Buddy Chat article is checked above, or says nothing a screen could change", () => {
    const checked = new Set([...LABELS, ...PRIVATE_LABELS].map(([id]) => id));
    const unchecked = HELP_ARTICLES.filter((a) => a.category === "Buddy Chat" && !checked.has(a.id)).map((a) => a.id);
    expect(unchecked).toEqual(["buddy-limits", "buddy-privacy"]);
  });

  it("the pages the Buddy Chat articles send people to are routed", () => {
    const app = web("App.tsx");
    for (const path of ["chat", "chat/buddies", "chat/safety"]) expect(app).toContain(`path: "${path}"`);
  });

  it("every article about salary says it is for trials only", () => {
    for (const id of ["hr-my-pay", "hr-my-salary", "hr-salary-setup", "hr-salary-run", "hr-salary-approve", "hr-salary-changes", "hr-salary-settlement", "hr-salary-bonus", "hr-salary-year", "hr-expense-pay"]) {
      expect(textOf(id), id).toContain("not checked by a payroll professional. Use it for trials only.");
    }
  });
});

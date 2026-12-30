/** The email to the person themselves when a device asks to join their Private chat, when somebody started it again as them, or removed the last device. It names no chat, no person and
 *  no device, and says what to do if it was not them. No setting switches it off, AND NOBODY CAN CHANGE ITS WORDS: it is how an owner learns that somebody else is at their account, an
 *  administrator included. So it is sent as it stands here, and is not among the email templates (template-store.service.ts). */
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { templates } from "../../mail-templates.js";
import { sendMail } from "../../mail.service.js";

const WORDS = {
  ASKED: { title: "A device asked to join", text: "Somebody signed in as you asked to use Private chat on one more device. It gets nothing until you approve it on your main device." },
  STARTED_AGAIN: { title: "Your Private chat was started again", text: "Somebody signed in as you started Private chat again. All your devices for it were removed, and the people you write to are told." },
  REMOVED_LAST: { title: "Your last Private chat device was removed", text: "Somebody signed in as you removed the last device of your Private chat. What is stored on it can't be opened again, and the people you write to are told." }
} as const;

export async function mailPrivateDevice(userId: string, what: keyof typeof WORDS): Promise<void> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user) return;
    await sendMail({ to: user.email, subject: WORDS[what].title, html: templates.buddyPrivateDevice(WORDS[what]), template: "buddy.private_device", skipBcc: true });
  } catch (error) {
    console.error(`[buddy-private] an email about a device could not be sent: ${errorCodeOf(error)}`);
  }
}

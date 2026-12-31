/** "A phone can sign in as you now", or can't any more: how somebody learns that it wasn't them. Not awaited, and a mail that can't be sent fails nothing. */
import { runInBackground } from "../../utils/run-in-background.js";
import { templates } from "../mail-templates.js";
import { dispatchTransactional } from "../notify.service.js";
import { tenantBaseUrl } from "../workspace-directory.service.js";

/** `what`: a sentence without its full stop. The phone's name in it is text of the person's own and is escaped where the mail is put together. */
export function mailDeviceKeyChanged(person: { name: string; email: string }, what: string): void {
  const send = async () => {
    const vars = { name: person.name, what, changedAt: new Date().toUTCString(), forgotUrl: `${tenantBaseUrl()}/forgot-password` };
    await dispatchTransactional({
      to: person.email,
      templateKey: "account.device_key_changed",
      vars,
      fallback: { subject: "Signing in with fingerprint or face was changed", html: templates.deviceKeyChanged(vars) }
    });
  };
  runInBackground(send(), "device-keys");
}

/** WHAT: the short notices on screen. They name people, so they go when the person signs out (`stop` in engine.ts). */
import type { BuddyNotice } from "@timesheet/shared";
import { toast } from "../../components/ui/toaster";
import { noticeTitle } from "./notices";

const shown = new Set<string | number>();
/** Both buttons can be hit with a finger: 44px, though the cross looks smaller. It sits in the corner of the screen, so its room is to the right and below. */
const BIG = { actionButton: "pointer-coarse:h-[44px]! pointer-coarse:px-4! max-sm:h-[44px]! max-sm:px-4!", closeButton: "after:absolute after:-top-[9px] after:-left-[9px] after:-right-[19px] after:-bottom-[19px] after:content-['']" };

export function showNotice(notice: BuddyNotice, open: () => void) {
  shown.add(toast(noticeTitle(notice), { description: notice.text ?? undefined, duration: 6000, classNames: BIG, action: { label: "Open", onClick: open } }));
}
export function dismissNotices() {
  const ids = [...shown];
  shown.clear();
  for (const id of ids) toast.dismiss(id);
}

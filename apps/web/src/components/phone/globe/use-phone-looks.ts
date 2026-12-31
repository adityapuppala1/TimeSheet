/**
 * For screens that can show before the session is read (start-up, lost connection): whether the page wears the phone design now. It follows
 * what lib/phone-look puts on <html>, which on a reload happens just after these screens first draw.
 */
import { useSyncExternalStore } from "react";

import { useMediaQuery } from "../../../lib/use-media-query";

function watch(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-look"] });
  return () => observer.disconnect();
}

export function usePhoneLooks(): boolean {
  const worn = useSyncExternalStore(watch, () => Boolean(document.documentElement.dataset.look), () => false);
  return useMediaQuery("(max-width: 1023.98px)") && worn;
}

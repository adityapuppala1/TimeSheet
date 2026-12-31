import { usePhoneFrame } from "../../../lib/phone-look";

/** For a row of face, words and badges: on a phone the badges go below before the words are squeezed. */
export function usePhoneWrap(): string | false {
  return usePhoneFrame() && "flex-wrap [&>div:nth-child(2)]:min-w-[11rem]";
}

/** A name that is a link keeps its full height in the phone frame, on tablet widths too. */
export function usePhoneTarget(): string | false {
  return usePhoneFrame() && "md:min-h-[44px]";
}

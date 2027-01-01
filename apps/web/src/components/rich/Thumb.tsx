/** The small picture of a text in a list, when it has one. It only decorates: the title says what it is. */
import { useState } from "react";
import type { HrMediaView } from "@timesheet/shared";
import { thumbOf } from "../../lib/rich-text";
import { fileUrl } from "../../services/api";

export function Thumb({ media, className = "h-12 w-12 rounded-[10px]" }: Readonly<{ media: readonly HrMediaView[] | undefined; className?: string }>) {
  const [broken, setBroken] = useState(false);
  const picture = thumbOf(media);
  if (!picture || broken) return null;
  return <img src={fileUrl(picture.url)} alt="" loading="lazy" decoding="async" className={`shrink-0 bg-muted object-cover ${className}`} onError={() => setBroken(true)} />;
}

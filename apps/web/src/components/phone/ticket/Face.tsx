import { fileUrl } from "../../../services/api";
import { initialsFor } from "../../../pages/Tickets";
import { Avatar, AvatarFallback, AvatarImage } from "../../ui/avatar";
import "./ticket.css";

export function Face({ name, url }: Readonly<{ name: string; url?: string | null }>) {
  const src = fileUrl(url);
  return (
    <Avatar className="ptk-face" title={name}>
      {src ? <AvatarImage src={src} alt={name} /> : null}
      <AvatarFallback className="text-[11px]">{initialsFor(name)}<span className="sr-only">{name}</span></AvatarFallback>
    </Avatar>
  );
}

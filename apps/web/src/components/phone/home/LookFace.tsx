/**
 * WHAT: the person's face on the phone Home. It opens "Look of the app" (LookSheet.tsx, loaded when first asked for). Where the workspace
 * has fixed the look, the face leads to the profile instead.
 */
import type { PhoneLook } from "@timesheet/shared";
import { lazy, Suspense, useState } from "react";
import { Link } from "react-router";
import { fileUrl } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { initialsFor } from "../../AccountMenu";
import { Avatar, AvatarFallback, AvatarImage } from "../../ui/avatar";

const LookSheet = lazy(() => import("./LookSheet"));

function Face() {
  const user = useAuthStore((s) => s.user);
  const photo = fileUrl(user?.avatarUrl);
  return (
    <Avatar className="b-sky-face" aria-hidden="true">
      {photo ? <AvatarImage src={photo} alt="" /> : null}
      <AvatarFallback>{initialsFor(user?.name)}</AvatarFallback>
    </Avatar>
  );
}

export function LookFace({ look }: Readonly<{ look: PhoneLook }>) {
  const fixed = useAuthStore((s) => Boolean(s.user?.phoneDesign?.fixed));
  const [open, setOpen] = useState(false);
  // Stays once it was opened, so that it can also close with its movement.
  const [wanted, setWanted] = useState(false);
  if (fixed) {
    return (
      <Link to="/app/profile" className="b-sky-me focus-ring" aria-label="Your profile">
        <Face />
      </Link>
    );
  }
  const show = () => {
    setWanted(true);
    setOpen(true);
  };
  return (
    <>
      <button type="button" className="b-sky-me focus-ring" aria-label="Change the look of the app" aria-haspopup="dialog" onClick={show}>
        <Face />
      </button>
      {wanted && (
        <Suspense fallback={null}>
          <LookSheet look={look} open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </>
  );
}

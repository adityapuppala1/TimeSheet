/**
 * WHAT: the person's face on the phone Home. It opens the Theme sheet (LookSheet.tsx, loaded when first asked for), as the
 * row on Me does.
 */
import type { PhoneLook } from "@timesheet/shared";
import { lazy, Suspense, useState, type ComponentProps } from "react";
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

/** The button that opens the Theme sheet, whatever it looks like. */
export function ThemeButton({ look, children, ...rest }: Readonly<{ look: PhoneLook } & ComponentProps<"button">>) {
  const fixed = useAuthStore((s) => Boolean(s.user?.phoneDesign?.fixed));
  const [open, setOpen] = useState(false);
  // Stays once it was opened, so that it can also close with its movement.
  const [wanted, setWanted] = useState(false);
  const show = () => {
    setWanted(true);
    setOpen(true);
  };
  return (
    <>
      <button {...rest} type="button" aria-haspopup="dialog" onClick={show}>
        {children}
      </button>
      {wanted && (
        <Suspense fallback={null}>
          <LookSheet look={look} fixed={fixed} open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </>
  );
}

export const LookFace = ({ look }: Readonly<{ look: PhoneLook }>) => (
  <ThemeButton look={look} className="b-sky-me focus-ring" aria-label="Change the theme of the app">
    <Face />
  </ThemeButton>
);

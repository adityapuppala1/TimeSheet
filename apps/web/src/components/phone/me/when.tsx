/** For a page that only needs a few things in another place in the phone design. */
import { Camera } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { receiptPhotoProblem } from "../../../lib/hr-support";
import { usePhoneFrame } from "../../../lib/phone-look";
import "./me.css";

export function OnPhone({ children }: Readonly<{ children: ReactNode }>) {
  return usePhoneFrame() ? children : null;
}

export function OnDesk({ children }: Readonly<{ children: ReactNode }>) {
  return usePhoneFrame() ? null : children;
}

/** `first` leads in the phone design, and follows on a computer. */
export function PhoneFirst({ first, then }: Readonly<{ first: ReactNode; then: ReactNode }>) {
  const phone = usePhoneFrame();
  const parts = [<Fragment key="then">{then}</Fragment>, <Fragment key="first">{first}</Fragment>];
  return phone ? parts.reverse() : parts;
}

/** A photo from the phone's camera, added to the files already chosen. */
export function CameraButton({ files, onChange, max }: Readonly<{ files: File[]; onChange: (files: File[]) => void; max: number }>) {
  const phone = usePhoneFrame();
  const [wrong, setWrong] = useState<string | null>(null);
  if (!phone || files.length >= max) return null;
  const take = (photo: File) => {
    const problem = receiptPhotoProblem(photo);
    setWrong(problem);
    if (!problem) onChange([...files, photo]);
  };
  return (
    <>
    <label className="pm-camera">
      <Camera className="h-5 w-5" aria-hidden="true" />
      Take a photo of the receipt
      <input
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          const photo = e.target.files?.[0];
          e.target.value = "";
          if (photo) take(photo);
        }}
      />
    </label>
    {wrong && <p role="alert" className="text-sm text-destructive">{wrong}</p>}
    </>
  );
}

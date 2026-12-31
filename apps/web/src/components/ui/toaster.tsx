import { useEffect } from "react";
import { usePhoneFrame } from "../../lib/phone-look";
import { letGoAfterTouch } from "../../lib/touch-let-go";
import { Toaster as SonnerToaster, toast } from "sonner";

/** In the phone design a message stands above the bottom menu, dark on light and light on dark, and is swiped away. */
const PHONE = {
  position: "bottom-center",
  richColors: false,
  closeButton: false,
  expand: false,
  // One message at a time: a pile of them covered the buttons under it.
  visibleToasts: 1,
  duration: 6000,
  offset: { bottom: "calc(var(--phone-nav, 0px) + var(--phone-over, 0px) + 16px)" },
  mobileOffset: { bottom: "calc(var(--phone-nav, 0px) + var(--phone-over, 0px) + 12px)", left: 12, right: 12 }
} as const;
const PHONE_CLASSES = {
  toast: "bg-foreground! text-background! border-transparent! rounded-[14px]! shadow-lg text-[15px]!",
  description: "text-background/80!",
  actionButton: "bg-transparent! text-background! underline underline-offset-4 text-[15px]! font-bold! min-h-[44px] px-3!"
};

export function Toaster() {
  const phone = usePhoneFrame();
  useEffect(() => (phone ? letGoAfterTouch(document) : undefined), [phone]);
  if (phone) return <SonnerToaster {...PHONE} toastOptions={{ classNames: PHONE_CLASSES }} />;
  return (
    <SonnerToaster
      position="top-right"
      richColors
      closeButton
      expand
      duration={4500}
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-popover group-[.toaster]:text-popover-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
          error: "group-[.toaster]:border-destructive/40!",
          success: "group-[.toaster]:border-success/40!",
          warning: "group-[.toaster]:border-warning/40!",
          info: "group-[.toaster]:border-info/40!"
        }
      }}
    />
  );
}

export { toast };

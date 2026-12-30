import * as React from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { useHeldFocus } from "../../lib/use-held-focus";
import { cn } from "../../lib/utils";

export const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, disabled, onFocus, onBlur, onClick, ...props }, ref) => {
  const focus = useHeldFocus(disabled);
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        "focus-ring peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-wait aria-disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input",
        focus.held && "cursor-not-allowed opacity-50",
        className
      )}
      {...props}
      {...(focus.held ? { "aria-disabled": true } : { disabled })}
      onFocus={(event) => {
        onFocus?.(event);
        focus.onFocus();
      }}
      onBlur={(event) => {
        onBlur?.(event);
        focus.onBlur(event);
      }}
      onClick={(event) => {
        // Radix changes nothing when it is prevented.
        if (focus.held) event.preventDefault();
        else onClick?.(event);
      }}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block h-5 w-5 rounded-full bg-background shadow-lg ring-0 transition data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0" />
    </SwitchPrimitive.Root>
  );
});
Switch.displayName = SwitchPrimitive.Root.displayName;

import { forwardRef, useEffect, useImperativeHandle, useRef, type ComponentPropsWithoutRef } from "react";
import { tabIndicatorVars } from "../../../lib/hr-ui-kit";
import { cn } from "../../../lib/utils";
import { TabsList } from "../../ui/tabs";

/**
 * Drop-in for TabsList with one pill that slides to the active tab (`.hr-tabs` in index.css). Until
 * a tab is measured the stock active background shows, so nothing depends on the effect running.
 */
export const HrTabsList = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof TabsList>>(({ className, ...props }, ref) => {
  const listRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => listRef.current!);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const place = () => {
      const vars = tabIndicatorVars(list.querySelector<HTMLElement>('[role="tab"][data-state="active"]'));
      list.toggleAttribute("data-indicator", vars !== null);
      for (const [name, value] of Object.entries(vars ?? {})) list.style.setProperty(name, value);
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(list);
    for (const tab of list.querySelectorAll('[role="tab"]')) resize.observe(tab);
    const changes = new MutationObserver(() => {
      for (const tab of list.querySelectorAll('[role="tab"]')) resize.observe(tab);
      place();
    });
    changes.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
    return () => {
      resize.disconnect();
      changes.disconnect();
    };
  }, []);
  return <TabsList ref={listRef} className={cn("hr-tabs", className)} {...props} />;
});
HrTabsList.displayName = "HrTabsList";

/**
 * A long settings tab as one board over folding sections, for the two tabs with dozens of them
 * (Attendance & Leave, People (HR)). Built on settings-sections.tsx so they look like every other tab.
 *
 * WHY CONTENT MOUNTS ON FIRST OPEN: each section loads its own data, and eighteen of them at once
 * would be eighteen requests nobody asked for. Once opened it stays mounted, so folding it never
 * throws away a half-typed value.
 *
 * WHY THE URL OPENS A SECTION: `?tab=…&section=…` is what notices, other pages and the board write,
 * so a link or a reload lands on the form it names.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router";
import { CardFrameContext } from "../ui/card";
import { SectionBoard, SettingsSection, useOpenSections, type BoardEntry } from "./settings-sections";

export interface BoardSection extends BoardEntry {
  group: string;
  render: () => ReactNode;
}

export function useBoardSections({ tab, defaults, ready = true }: { tab: string; defaults: string[]; ready?: boolean }) {
  const { isOpen, toggle, reveal } = useOpenSections(`ts.settings.${tab}.open`, defaults);
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const requested = params.get("section");
  // Another tab's link must not open anything here: both long tabs stay mounted once visited.
  const mine = (params.get("tab") ?? tab) === tab;

  useEffect(() => {
    if (ready && mine && requested) reveal(requested, tab);
  }, [ready, mine, requested, key, reveal, tab]);

  return {
    prefix: tab,
    isOpen,
    toggle,
    reveal: (id: string) => reveal(id, tab),
    /** A board tile: open, scroll, and leave the address pointing at it. */
    pick: (id: string) => {
      const next = new URLSearchParams(params);
      next.set("tab", tab);
      next.set("section", id);
      setParams(next, { replace: true });
      reveal(id, tab);
    }
  };
}

export function BoardSections({
  title,
  summary,
  sections,
  control,
  between
}: Readonly<{ title: string; summary: ReactNode; sections: BoardSection[]; control: ReturnType<typeof useBoardSections>; between?: ReactNode }>) {
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set());
  const unseen = sections.filter((s) => control.isOpen(s.id) && !visited.has(s.id));
  if (unseen.length > 0) setVisited(new Set([...visited, ...unseen.map((s) => s.id)]));
  const groups = [...new Set(sections.map((s) => s.group))];
  return (
    <>
      <SectionBoard title={title} summary={summary} entries={sections} onPick={control.pick} columns={4} />
      {between}
      {groups.map((group) => (
        <div key={group} className="grid min-w-0 gap-3">
          <h2 className="pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{group}</h2>
          {sections
            .filter((s) => s.group === group)
            .map((s) => (
              <SettingsSection key={s.id} id={s.id} prefix={control.prefix} name={s.name} blurb={s.blurb} state={s.state} stateLabel={s.stateLabel} Icon={s.Icon} value={s.value} open={control.isOpen(s.id)} onToggle={() => control.toggle(s.id)}>
                {/* The forms keep their own boxes: the section frames the group, not each field. */}
                <CardFrameContext.Provider value="framed">{visited.has(s.id) || control.isOpen(s.id) ? s.render() : null}</CardFrameContext.Provider>
              </SettingsSection>
            ))}
        </div>
      ))}
    </>
  );
}

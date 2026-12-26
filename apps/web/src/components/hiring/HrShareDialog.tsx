/** The job's public link, with a source so applications say where they came from. */
import { Copy } from "lucide-react";
import { useState } from "react";
import { hrBuiltInSources, type HrNamed } from "@timesheet/shared";
import { runInBackground } from "../../lib/run-in-background";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** `linkOnly`: the job is not listed on the careers page. */
export function HrShareSheet({ path, sources, linkOnly, onClose }: Readonly<{ path: string; sources: HrNamed[]; linkOnly: boolean; onClose: () => void }>) {
  // ?s= takes the workspace's own sources only: the server ignores a built-in one.
  const places = sources.filter((s) => !(hrBuiltInSources as readonly string[]).includes(s.id));
  const [source, setSource] = useState("");
  const [said, setSaid] = useState("");
  const query = source ? `?s=${encodeURIComponent(source)}` : "";
  const link = `${window.location.origin}${path}${query}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setSaid("Link copied.");
    } catch {
      setSaid("Could not copy. Select the link and copy it.");
    }
  };
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title="Share link" description="Anyone with this link can read the job and apply.">
      <div className="grid min-w-0 gap-3">
        <HrField label="Where you will post it" help={linkOnly ? "Choose a place to mark its applications. Without one they show as “Careers page”, though this job is not listed there." : "Applications from this link are marked with it."}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={source} onChange={(e) => { setSource(e.target.value); setSaid(""); }}>
              <option value="">{linkOnly ? "No particular place" : "Careers page"}</option>
              {places.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Link">{(p) => <Input {...p} readOnly className="min-h-[44px]" value={link} onFocus={(e) => e.target.select()} />}</HrField>
        <Button className="min-h-[44px] justify-self-start" onClick={() => runInBackground(copy())}>
          <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Copy link
        </Button>
        <p role="status" className="text-sm text-muted-foreground">{said}</p>
      </div>
    </HrSheet>
  );
}

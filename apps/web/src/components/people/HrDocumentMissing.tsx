/** "Not uploaded yet": the types this person can still add and has nothing on file for. */
import { Plus } from "lucide-react";
import type { HrDocumentTypeView } from "@timesheet/shared";
import { Button } from "../ui/button";

export function HrDocumentMissing({ types, onUpload }: Readonly<{ types: HrDocumentTypeView[]; onUpload: (typeId: string) => void }>) {
  if (types.length === 0) return null;
  return (
    <section className="grid min-w-0 gap-2" aria-label="Not uploaded yet">
      <h3 className="text-sm font-semibold">Not uploaded yet</h3>
      <ul className="grid min-w-0 gap-2 lg:grid-cols-2">
        {types.map((t) => (
          <li key={t.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="grid min-w-0 gap-0.5">
              <span className="min-w-0 break-words text-sm font-medium">{t.name}</span>
              {t.description && <span className="min-w-0 break-words text-xs text-muted-foreground">{t.description}</span>}
            </div>
            <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Upload ${t.name}`} onClick={() => onUpload(t.id)}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Upload
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

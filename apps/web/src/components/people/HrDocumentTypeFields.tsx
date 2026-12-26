/** What a document's type asks for with a file: its upload notice, the masked-copy tick and the expiry date. */
import type { HrDocumentTypeView } from "@timesheet/shared";
import { HR_DOCUMENT_MASK_CHECK_LABEL } from "../../lib/hr-documents";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface HrDocumentTypeFieldsProps {
  type: HrDocumentTypeView | null;
  idBase: string;
  masked: boolean;
  onMasked: (value: boolean) => void;
  expiresOn: string;
  onExpiresOn: (value: string) => void;
}

export function HrDocumentTypeFields({ type, idBase, masked, onMasked, expiresOn, onExpiresOn }: Readonly<HrDocumentTypeFieldsProps>) {
  if (!type) return null;
  return (
    <>
      {type.uploadNotice && (
        <p role={type.maskedCopyOnly ? "alert" : undefined} className={type.maskedCopyOnly ? "rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" : "text-xs text-muted-foreground"}>
          {type.uploadNotice}
        </p>
      )}
      {type.maskedCopyOnly && (
        <div className="flex min-h-[44px] items-start gap-2">
          <Checkbox id={`${idBase}-mask`} className="mt-0.5" checked={masked} onCheckedChange={(v) => onMasked(v === true)} />
          <Label htmlFor={`${idBase}-mask`} className="leading-snug">
            {HR_DOCUMENT_MASK_CHECK_LABEL}
          </Label>
        </div>
      )}
      {type.hasExpiry && (
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${idBase}-expiry`}>Expiry date</Label>
          <Input id={`${idBase}-expiry`} type="date" className="min-h-[44px]" value={expiresOn} onChange={(e) => onExpiresOn(e.target.value)} />
        </div>
      )}
    </>
  );
}

/** Previous and Next for the hiring lists. Shows nothing for a single page. */
import { Button } from "../ui/button";

export function HrPager({ page, total, size, onPage }: Readonly<{ page: number; total: number; size: number; onPage: (page: number) => void }>) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" className="min-h-[44px]" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <span className="text-sm text-muted-foreground">{`Page ${page} of ${pages}`}</span>
      <Button variant="outline" className="min-h-[44px]" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

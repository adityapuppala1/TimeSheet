/** "Add a ..." from a list: it acts only when an item is chosen, never while arrowing through. */
import { Plus } from "lucide-react";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";

export function AddMenu({ label, items, disabled = false, onChoose }: Readonly<{ label: string; items: ReadonlyArray<{ id: string; name: string }>; disabled?: boolean; onChoose: (id: string) => void }>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={disabled}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
        {items.map((item) => (
          <DropdownMenuItem key={item.id} className="min-h-[44px]" onSelect={() => onChoose(item.id)}>
            {item.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

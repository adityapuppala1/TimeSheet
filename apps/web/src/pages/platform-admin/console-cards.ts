/**
 * The console's tables as cards on a narrow screen: each cell gets the heading of its column for the card to show. A browser drops the
 * table's meaning once its rows are no longer laid out as a table, so the roles are said outright.
 */
const roles = (el: Element, selector: string, role: string) => el.querySelectorAll(selector).forEach((part) => part.setAttribute("role", role));

export function nameCells(table: HTMLTableElement): void {
  table.setAttribute("role", "table");
  roles(table, "thead, tbody, tfoot", "rowgroup");
  roles(table, "tr", "row");
  roles(table, "thead th", "columnheader");
  roles(table, "tbody th", "rowheader");
  roles(table, "tbody td", "cell");
  const heads = [...table.querySelectorAll("thead tr:last-child > *")].map((th) => th.textContent?.trim() ?? "");
  table.querySelectorAll("tbody tr").forEach((row) => {
    [...row.children].forEach((cell, i) => {
      const head = (cell as HTMLTableCellElement).colSpan > 1 ? "" : (heads[i] ?? "");
      if (cell.getAttribute("data-label") !== head) cell.setAttribute("data-label", head);
    });
  });
}

/**
 * "Search everyone in the company" on My team / Org chart (HRMS round 3, phase 5). Any signed-in person. The server sends
 * public fields only (photo, name, designation, department, work email, manager, reporting line). "View in org chart"
 * expands and highlights the person on the chart below.
 */
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Mail, Network, Search } from "lucide-react";
import { useState } from "react";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { initialsFor } from "../../lib/identity-colors";
import { serverMessage } from "../../lib/payroll";
import { fileUrl, teamApi } from "../../services/api";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";

const MIN_QUERY = 2;

export function PeopleSearchCard({ onViewInOrgChart }: Readonly<{ onViewInOrgChart: (id: string) => void }>) {
  const [text, setText] = useState("");
  const q = useDebouncedValue(text.trim(), 300);
  const search = useQuery({ queryKey: ["team", "people-search", q], queryFn: () => teamApi.peopleSearch(q), enabled: q.length >= MIN_QUERY, retry: false });
  const items = search.data ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Search className="h-4 w-4 text-primary" aria-hidden="true" /> Search everyone in the company
        </CardTitle>
        <CardDescription>Find a colleague by name, work email, designation or department.</CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <Input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type at least 2 letters"
          aria-label="Search everyone in the company"
          maxLength={80}
        />
        {q.length >= MIN_QUERY && search.isLoading && <Skeleton className="h-16 w-full" />}
        {search.isError && <p className="text-sm text-destructive">{serverMessage(search.error, "Could not search just now.")}</p>}
        {q.length >= MIN_QUERY && search.isSuccess && items.length === 0 && <p className="text-sm text-muted-foreground">No one matches that.</p>}
        {items.length > 0 && (
          <ul className="grid min-w-0 gap-2" aria-label="Search results">
            {items.map((p) => {
              const avatar = fileUrl(p.avatarUrl);
              return (
                <li key={p.id} className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3 text-sm shadow-xs sm:grid-cols-[auto_1fr_auto] sm:items-center">
                  <Avatar className="h-10 w-10">
                    {avatar ? <AvatarImage src={avatar} alt="" /> : null}
                    <AvatarFallback className="text-xs">{initialsFor(p.name)}</AvatarFallback>
                  </Avatar>
                  <div className="grid min-w-0 gap-0.5">
                    <p className="truncate font-semibold">{p.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{[p.designation, p.department].filter(Boolean).join(" · ") || "No designation set"}</p>
                    <a href={`mailto:${p.workEmail}`} className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-primary hover:underline">
                      <Mail className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{p.workEmail}</span>
                    </a>
                    <p className="flex min-w-0 flex-wrap items-center gap-0.5 text-xs text-muted-foreground" aria-label="Reporting line">
                      {p.reportingLine.length === 0 ? (
                        <span>No manager set</span>
                      ) : (
                        [...p.reportingLine.map((m) => m.name), p.name].map((n, i, all) => (
                          <span key={`${n}-${i}`} className="inline-flex items-center gap-0.5">
                            <span className={i === all.length - 1 ? "font-medium text-foreground" : ""}>{n}</span>
                            {i < all.length - 1 && <ChevronRight className="h-3 w-3" aria-hidden="true" />}
                          </span>
                        ))
                      )}
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" className="min-h-[36px] justify-self-start" onClick={() => onViewInOrgChart(p.id)}>
                    <Network className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                    View in org chart
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

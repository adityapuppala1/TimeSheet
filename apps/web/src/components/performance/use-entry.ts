/**
 * One person in one cycle, always read fresh. `data` is null once access is lost. `generation` changes on "Load the
 * latest", so forms start again.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HrPerfEntryView } from "@timesheet/shared";
import { goneAsNull } from "../../lib/hr-perf";
import { hrPerfApi, hrPerfEntryKey } from "../../services/hr-perf-api";

export function usePerfEntry(id: string) {
  const qc = useQueryClient();
  const [generation, setGeneration] = useState(0);
  const query = useQuery({ queryKey: hrPerfEntryKey(id), queryFn: () => hrPerfApi.entry(id).catch(goneAsNull), enabled: id !== "", retry: false, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false, refetchOnReconnect: false });
  return {
    query,
    generation,
    onEntry: (next: HrPerfEntryView) => qc.setQueryData(hrPerfEntryKey(id), next),
    reload: async () => {
      // Nothing new arrived: the forms keep what was typed.
      if (!(await query.refetch()).isError) setGeneration((g) => g + 1);
    }
  };
}

/** What the signed-in person may do with salary (menus and pages), and the legal rules. Asked only where the plan includes the module. */
import { useQuery } from "@tanstack/react-query";
import { HR_SALARY_ACCESS_KEY, HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../services/hr-salary-api";
import { useAuthStore } from "../store/auth";
import { readsRuns } from "./hr-salary";
import { useHrmsStatus } from "./use-hrms";

export function useSalaryModule(): { entitled: boolean; enabled: boolean } {
  const status = useHrmsStatus();
  return { entitled: status?.entitled?.salary === true, enabled: status?.enabled?.salary === true };
}

export function useSalaryAccess() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const { entitled } = useSalaryModule();
  return useQuery({ queryKey: HR_SALARY_ACCESS_KEY, queryFn: hrSalaryApi.access, enabled: signedIn && entitled, staleTime: 60_000, retry: false });
}

/** The menu entries: the runs for those who read them, the set-up for those who set up, the checking of proofs, and one's own results and tax. */
export function useSalaryMenus(): { salaryRuns: boolean; salarySetup: boolean; salaryOwn: boolean; salaryTax: boolean; salaryProofs: boolean; salaryFiles: boolean } {
  const access = useSalaryAccess().data;
  return { salaryRuns: readsRuns(access), salarySetup: access?.setup === true, salaryOwn: access?.own === true, salaryTax: access?.tax === true, salaryProofs: access?.proofs === true, salaryFiles: access?.files === true };
}

/** The legal rules as this workspace sees them. Anybody with a salary right may read them. */
export function useSalaryRules(enabled = true) {
  return useQuery({ queryKey: [...HR_SALARY_KEY, "rules"], queryFn: hrSalaryApi.rules, enabled, ...SALARY_QUERY });
}

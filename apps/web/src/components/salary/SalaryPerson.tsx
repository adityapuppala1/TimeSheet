/** Choosing an employee for salary. The server lists them for every salary right, so the People directory (hr:view) isn't needed. The reader is never offered. */
import { HR_SALARY_KEY, hrSalaryApi } from "../../services/hr-salary-api";
import { PersonPicker, type PersonSource, type PickedPerson } from "../people/PersonPicker";

const SALARY_PEOPLE: PersonSource = {
  key: (term) => [...HR_SALARY_KEY, "pick", term],
  find: async (term) => {
    const found = await hrSalaryApi.findPeople(term);
    return { total: found.total, people: found.items.map((p) => ({ id: p.id, name: p.name, detail: [p.employeeCode, p.jobTitle].filter(Boolean).join(" · ") || null })) };
  }
};

export function SalaryPerson({ label = "Person", required = true, value, onChange, error }: Readonly<{ label?: string; required?: boolean; value: PickedPerson | null; onChange: (p: PickedPerson | null) => void; error?: string }>) {
  return (
    <div className="grid min-w-0 gap-1">
      <PersonPicker label={label} required={required} value={value} onChange={onChange} source={SALARY_PEOPLE} error={error} errorId="salary-person-error" help="By name or employee ID." />
      {error && <p id="salary-person-error" role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

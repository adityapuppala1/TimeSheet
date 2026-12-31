/**
 * WHAT: the timesheet entry form — project/module/submodule/activity picker, rich-text task
 * description, optional ticket link, file attachments, save-as-draft or submit-for-approval.
 * WHY `calculateHours` is shared (`@timesheet/shared`): both this form's live "hours worked"
 * preview and the backend's persisted `totalHours` must agree exactly, so the calculation lives
 * in one place both sides import rather than being re-implemented twice and risking drift.
 * WHO calls the backing API: `controllers/timesheet.controller.ts`'s draft/submit routes.
 */
import { zodResolver } from "@hookform/resolvers/zod";
import { PageHeader } from "../components/PageHeader";
import { WeekDraftPanel } from "../components/WeekDraftPanel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { calculateHours } from "@timesheet/shared";
import { useEarliestLoggableDate } from "../hooks/use-timesheet-backdate";
import { AlertTriangle, CalendarClock, Check, ChevronsUpDown, CircleAlert, Eraser, Save, Send, Sparkles, Ticket } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { useBlocker, useLocation } from "react-router";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { FileDropzone } from "../components/ui/file-dropzone";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "../components/ui/form";
import { Progress } from "../components/ui/progress";
import { RichTextEditor } from "../components/ui/rich-text-editor";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../components/ui/command";
import { SearchableSelect } from "../components/ui/searchable-select";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Separator } from "../components/ui/separator";
import { toast } from "../components/ui/toaster";
import { DatePicker, TimeField } from "../components/ui/date-picker";
import { activityTypeApi, projectApi, ticketApi, timesheetApi, type AIRefineField } from "../services/api";
import { AiRefinePanel, AiRefineTrigger, useAiRefine } from "../components/AiRefine";
import { FaceVerificationDialog } from "../components/FaceVerificationDialog";
import { useFaceStatus } from "../lib/use-face-status";
import { plainTextLength } from "../lib/safe-html";
import { runInBackground } from "../lib/run-in-background";
import { localDateKey } from "../lib/local-date";
import { dayTotalFor } from "../lib/day-total";
import { againEntry, againValues } from "../lib/log-again";
import { useAuthStore } from "../store/auth";
import { attendanceApi } from "../services/attendance-api";
import { dayOffPrompt } from "../lib/day-grid";
import { TimesheetEntryDialog } from "../components/TimesheetEntryDialog";
import { Skeleton } from "../components/ui/skeleton";
import { usePhoneFrame } from "../lib/phone-look";
import { MissedDayReasonFields } from "../components/MissedDayReasonFields";
import { missedReasonProblem, readMissedDayRefusal, type MissedReasonOption } from "../lib/missed-day-reason";
import { buzz } from "../lib/phone-motion";

const PhoneTimesheet = lazy(() => import("../components/phone/timesheet/PhoneTimesheet"));

const MAX_DAILY_HOURS = 12;
const OPEN_TICKET_STATUSES = "OPEN,IN_PROGRESS,IN_REVIEW,REOPENED";

const schema = z.object({
  projectId: z.string().min(1, "Pick a project"),
  moduleId: z.string().min(1, "Pick a module"),
  submoduleId: z.string().optional(),
  ticketId: z.string().optional(),
  activityType: z.string().min(1, "Pick an activity"),
  taskDescription: z.string().min(10, "At least 10 characters"),
  workDate: z.string().min(1, "Pick a date"),
  startTime: z.string().min(1, "Required"),
  endTime: z.string().min(1, "Required"),
  notes: z.string().optional()
});

type FormData = z.infer<typeof schema>;

/**
 * Searchable ticket picker — a plain dropdown is fine at 10 tickets and useless at 200, and a
 * busy project easily has 200. Type-ahead filters on key AND title ("OPS-381", "lineage",
 * either works), keyboard-navigable, with an explicit "Not linked" row so clearing the link is
 * a first-class choice rather than a hunt for an empty option.
 */
function TicketPicker({
  tickets,
  value,
  onChange,
  disabled,
  placeholder,
  modal
}: {
  tickets: Array<{ id: string; key: string; title: string }>;
  value: string;
  onChange: (ticketId: string) => void;
  disabled: boolean;
  placeholder: string;
  /** Inside a sheet the list needs its own scroll lock, or a finger cannot scroll it. */
  modal?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = tickets.find((ticket) => ticket.id === value);

  return (
    <Popover open={open} onOpenChange={setOpen} modal={modal}>
      <PopoverTrigger asChild>
        <FormControl>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
          /* `min-w-0` is load-bearing, not tidying. `truncate` sets overflow:hidden +
             text-overflow:ellipsis, but a flex/grid item defaults to `min-width: auto`, which
             refuses to shrink below its own content — so a long value grows the trigger past its
             column instead of ellipsing, and the whole page scrolls sideways. Measured: a 250px
             cell rendering a 727px trigger. Needed on the button (a grid item) AND on the span
             (a flex item inside it). */
            className="w-full min-w-0 justify-between font-normal"
          >
            <span className={`min-w-0 truncate ${selected ? "" : "text-muted-foreground"}`}>
              {selected ? `${selected.key} — ${selected.title}` : placeholder}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </FormControl>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
        <Command>
          <CommandInput placeholder="Search by key or title…" />
          <CommandList>
            <CommandEmpty>No open tickets match.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__none__ not linked"
                onSelect={() => {
                  onChange("");
                  setOpen(false);
                }}
              >
                <Check className={`mr-2 h-4 w-4 ${value === "" ? "opacity-100" : "opacity-0"}`} />
                <span className="text-muted-foreground">Not linked</span>
              </CommandItem>
              {tickets.map((ticket) => (
                <CommandItem
                  key={ticket.id}
                  // cmdk filters on this string — key + title together is what makes both
                  // "OPS-381" and a word from the title find the row.
                  value={`${ticket.key} ${ticket.title}`}
                  onSelect={() => {
                    onChange(ticket.id);
                    setOpen(false);
                  }}
                >
                  <Check className={`mr-2 h-4 w-4 shrink-0 ${value === ticket.id ? "opacity-100" : "opacity-0"}`} />
                  <Ticket className="mr-2 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    <span className="font-medium">{ticket.key}</span>
                    <span className="text-muted-foreground"> — {ticket.title}</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A rich-text field with the AI refine affordance wired in. Its own component, not an inline
 * fragment, because `useAiRefine` is a hook and react-hook-form's `render` prop is a plain
 * callback — hooks called in there would belong to `FormField`, not to the field.
 *
 * The trigger sits beside the label rather than inside it: `FormLabel` renders a real `<label>`,
 * and a button inside a label is a click that can activate the labelled control instead of itself.
 */
function RefinableRichText({
  refineField,
  refineLabel,
  label,
  value,
  onChange,
  placeholder,
  minHeight,
  maxHeight,
  ariaLabel,
  meta
}: {
  refineField: AIRefineField;
  refineLabel: string;
  label: React.ReactNode;
  value: string;
  onChange: (html: string) => void;
  placeholder: string;
  minHeight: string;
  /** Where the writing area starts scrolling instead of growing. Left to the editor's default
   *  on this page — it is a long form, not a dialog, so there is room. */
  maxHeight?: string;
  ariaLabel: string;
  /** Anything shown at the right of the label row alongside the trigger (e.g. a character count). */
  meta?: React.ReactNode;
}) {
  const refine = useAiRefine({ field: refineField, value, onChange, label: refineLabel });

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <FormLabel>{label}</FormLabel>
        <div className="flex items-center gap-2">
          {meta}
          <AiRefineTrigger state={refine} />
        </div>
      </div>
      <FormControl>
        <RichTextEditor
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          minHeight={minHeight}
          maxHeight={maxHeight}
          ariaLabel={ariaLabel}
        />
      </FormControl>
      <AiRefinePanel state={refine} />
    </>
  );
}

export function Timesheet() {
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<File[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const mutationLock = useRef(false);
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => projectApi.list() });
  const currentUser = useAuthStore((s) => s.user);
  /** Today on the PROFILE's calendar, the day the server checks a work date against — see
   *  lib/local-date.ts. Read at each use, so a form left open past midnight still caps correctly. */
  const todayKey = () => localDateKey(new Date(), currentUser?.timezone);
  /** The earliest day the calendar offers — the workspace admin's back-date window, or undefined for
   *  "no restriction" (see hooks/use-timesheet-backdate.ts). The server refuses an older date either way. */
  const earliestDate = useEarliestLoggableDate(todayKey());
  /**
   * The activity list, from the workspace's own catalog rather than the frozen twelve-item array
   * in `@timesheet/shared`. A super admin edits it on the Projects screen; this picker is what
   * their edit is FOR. Only active rows come back — a retired activity must not still be
   * offered — and the API falls back to the shared defaults when the table is empty, so a
   * workspace whose seed never ran still gets a usable form instead of an empty dropdown.
   */
  const activityTypesQuery = useQuery({ queryKey: ["activity-types"], queryFn: () => activityTypeApi.list() });
  const activityOptions = activityTypesQuery.data ?? [];

  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      projectId: "",
      moduleId: "",
      submoduleId: "",
      ticketId: "",
      activityType: "Development",
      taskDescription: "",
      notes: "",
      workDate: todayKey(),
      startTime: "09:30",
      endTime: "18:00"
    }
  });

  const hasUnsavedChanges = form.formState.isDirty || files.length > 0;
  const blocker = useBlocker(hasUnsavedChanges);
  const discardPromptOpen = confirmClear || blocker.state === "blocked";

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasUnsavedChanges]);

  const formRef = useRef<HTMLFormElement>(null);
  const location = useLocation();
  /** The reason of the returned entry that is being logged again. */
  const [returned, setReturned] = useState<string | null>(null);

  // The phone design. Its state lives here, above the branch, so that turning the screen loses nothing.
  const phone = usePhoneFrame();
  const [entryOpen, setEntryOpen] = useState(false);
  const [phoneDay, setPhoneDay] = useState<string | null>(null);
  const [phoneView, setPhoneView] = useState<"day" | "week">("day");
  const [viewId, setViewId] = useState<string | null>(null);
  /** The question "discard?" came from closing the sheet, not from its Clear button. */
  const closingSheet = useRef(false);

  /**
   * The default is the string "Development", which is only a safe default while that activity
   * exists and is enabled. A workspace that renames or disables it would otherwise open this form
   * with a select showing nothing, and submit an activity the server no longer offers. Runs when
   * the catalog lands, and only when the current value is genuinely absent from it — so it never
   * overwrites a choice the user has already made.
   */
  useEffect(() => {
    if (activityOptions.length === 0) return;
    const current = form.getValues("activityType");
    if (activityOptions.some((option) => option.name === current)) return;
    form.setValue("activityType", activityOptions[0].name);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `form` is a stable RHF instance
  }, [activityOptions]);

  // "Log again" on a returned entry. The old values stay the form's defaults, so the filled-in entry counts as unsaved work.
  useEffect(() => {
    const again = againEntry(location.state);
    if (!again) return;
    form.reset(againValues(again), { keepDefaultValues: true });
    // Those of an unsaved entry that was just given up.
    setFiles([]);
    setReturned(again.rejectionReason ?? "No reason was written.");
    setPhoneDay(String(again.workDate).slice(0, 10));
    setViewId(null);
    setEntryOpen(true);
    // Used up: a reload must not fill it in a second time. Written past the router, which would ask "discard?" about the entry just filled in.
    window.history.replaceState({ ...window.history.state, usr: null }, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per navigation; `form` is a stable RHF instance
  }, [location.key]);

  /**
   * Take the user to the first field that failed validation.
   *
   * react-hook-form's built-in `shouldFocusError` only fires for fields it holds a DOM ref for.
   * Every select on this form is a Radix trigger rendered through `<Controller>`, so RHF has no
   * ref for them and a failed submit did nothing the user could see — the offending field is
   * usually scrolled off-screen, so the form just appeared not to respond to the button.
   *
   * Keying off `aria-invalid` (stamped by shadcn's `FormControl` on whichever element is in
   * error) rather than a field-name lookup means this keeps working as fields are added, moved
   * or reordered: the first match in document order IS the first error on screen, with no
   * name -> element map to keep in sync.
   */
  const focusFirstInvalid = useCallback(() => {
    // Next frame: `FormMessage` has to render before we scroll, or we centre the field on its
    // pre-error position and it shifts out from under the user as the message expands.
    requestAnimationFrame(() => {
      const target = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (!target) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
      // preventScroll so focus() doesn't fight the smooth scroll above with a second jump.
      target.focus({ preventScroll: true });

      const label = target.id ? formRef.current?.querySelector(`label[for="${CSS.escape(target.id)}"]`) : null;
      toast.error("Check the highlighted field", {
        description: label?.textContent ? `"${label.textContent.trim()}" needs attention before this can be saved.` : undefined
      });
    });
  }, []);

  const projectId = form.watch("projectId");
  const moduleId = form.watch("moduleId");
  const start = form.watch("startTime");
  const end = form.watch("endTime");
  const workDate = form.watch("workDate");

  const selectedProject = useMemo(
    () => projects.data?.find((p: any) => p.id === projectId),
    [projects.data, projectId]
  );
  const selectedModule = useMemo(
    () => selectedProject?.modules?.find((m: any) => m.id === moduleId),
    [selectedProject, moduleId]
  );
  const total = calculateHours(start || "00:00", end || "00:00");

  const openTickets = useQuery({
    queryKey: ["tickets", "for-timesheet", projectId],
    queryFn: () => ticketApi.list({ projectId, status: OPEN_TICKET_STATUSES }),
    enabled: Boolean(projectId)
  });

  /**
   * The meter's source: the CURRENT user's entries on the chosen day, asked of the server for that
   * day. It used to be the unscoped list — the whole workspace's newest 100 rows for a
   * `reports:view` holder — summed by date alone, so a manager's own Submit was disabled by their
   * reports' hours. `dayTotalFor` also filters by user, because a viewer-of-all gets everybody's
   * rows for the date from this route. Keyed under `["timesheets"]` so a save refreshes it.
   */
  const dayEntries = useQuery({
    queryKey: ["timesheets", "day", currentUser?.id, workDate],
    queryFn: () => timesheetApi.list({ userId: currentUser!.id, from: workDate, to: workDate }),
    enabled: Boolean(currentUser?.id && workDate)
  });
  const dayTotal = useMemo(
    () => dayTotalFor(Array.isArray(dayEntries.data) ? dayEntries.data : [], currentUser?.id, workDate),
    [dayEntries.data, currentUser?.id, workDate]
  );

  /**
   * V17 A4: the first entry on a past working day needs a reason. The server decides (holidays,
   * working days, existing entries, an earlier reason, the workspace toggle); this asks it whenever
   * the date changes so the prompt is on screen BEFORE Save. A 422 refusal opens the same prompt,
   * which covers anything the check could not know in time. Keyed under ["timesheets"] so a save
   * refreshes it — the second entry on that day no longer needs one.
   */
  // 7.0.0: leave or a holiday on the picked day ("You're on leave today (PL)"). The day-grid
  // endpoint answers { enabled: false } with Attendance & Leave off, so nothing shows then.
  const dayStatus = useQuery({
    queryKey: ["attendance", "day-grid", "self", workDate],
    queryFn: () => attendanceApi.dayGrid(workDate, workDate),
    enabled: Boolean(currentUser?.id && workDate),
    staleTime: 5 * 60_000
  });
  const offPrompt = useMemo(() => {
    const grid = dayStatus.data;
    if (!grid?.enabled) return null;
    const mine = grid.people.find((p) => p.userId === currentUser?.id);
    return dayOffPrompt(mine?.days[workDate], workDate === todayKey());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayStatus.data, currentUser?.id, workDate]);
  const workDateIsPast = Boolean(workDate) && workDate < todayKey();
  const missedCheck = useQuery({
    queryKey: ["timesheets", "missed-day", currentUser?.id, workDate],
    queryFn: () => attendanceApi.missedDayCheck(workDate),
    enabled: Boolean(currentUser?.id) && workDateIsPast,
    staleTime: 30_000
  });
  const [missedCode, setMissedCode] = useState("");
  const [missedNote, setMissedNote] = useState("");
  const [missedError, setMissedError] = useState<{ field: "missedReasonCode" | "missedReasonNote"; message: string } | null>(null);
  const [missedRefusal, setMissedRefusal] = useState<{ date: string; options: MissedReasonOption[] } | null>(null);
  const missedRef = useRef<HTMLDivElement>(null);
  const refusalForDate = missedRefusal?.date === workDate ? missedRefusal : null;
  const missedRequired = workDateIsPast && (Boolean(missedCheck.data?.required) || Boolean(refusalForDate));
  const missedOptions = refusalForDate?.options.length ? refusalForDate.options : (missedCheck.data?.options ?? []);

  // A different day is a different question.
  useEffect(() => {
    setMissedCode("");
    setMissedNote("");
    setMissedError(null);
  }, [workDate]);

  const showMissedPrompt = (problem: { field: "missedReasonCode" | "missedReasonNote"; message: string }) => {
    setMissedError(problem);
    requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      missedRef.current?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    });
    toast.error("Tell us why this day was missed", { description: problem.message });
  };

  /** True when the reason (if one is needed) is complete; otherwise shows the prompt. */
  const missedReasonReady = (): boolean => {
    if (!missedRequired) return true;
    const problem = missedReasonProblem(missedOptions, missedCode, missedNote);
    if (problem) {
      showMissedPrompt(problem);
      return false;
    }
    setMissedError(null);
    return true;
  };

  const projectedDayTotal = dayTotal + total;
  const overCap = projectedDayTotal > MAX_DAILY_HOURS;
  const capPercent = Math.min(100, Math.round((projectedDayTotal / MAX_DAILY_HOURS) * 100));

  const mutation = useMutation({
    mutationFn: ({ values, draft, faceVerificationId }: { values: FormData; draft: boolean; faceVerificationId?: string }) => {
      const payload = {
        ...values,
        taskDescription: values.taskDescription, // stays HTML — server keeps as text
        notes: values.notes ?? "",
        // Single-use token proving a live identity check just passed. Only present when the
        // workspace policy covers this user; the server re-checks whether it was required at
        // all, so omitting it can never bypass the gate.
        ...(faceVerificationId ? { faceVerificationId } : {}),
        // Only when the server asked for one; it ignores them otherwise.
        ...(missedRequired && missedCode ? { missedReasonCode: missedCode, missedReasonNote: missedNote.trim() } : {})
      };
      if (files.length) {
        const fd = new window.FormData();
        Object.entries(payload).forEach(([key, value]) => fd.append(key, value ?? ""));
        files.forEach((file) => fd.append("attachments", file));
        return timesheetApi.submitForm(fd, draft);
      }
      return timesheetApi.submit(payload, draft);
    },
    onSuccess: (_data, variables) => {
      runInBackground(queryClient.invalidateQueries({ queryKey: ["timesheets"] }));
      setFiles([]);
      setReturned(null);
      setEntryOpen(false);
      setPhoneDay(variables.values.workDate);
      setMissedRefusal(null);
      setMissedCode("");
      setMissedNote("");
      setMissedError(null);
      form.reset({
        projectId: form.getValues("projectId"),
        moduleId: form.getValues("moduleId"),
        submoduleId: "",
        ticketId: "",
        activityType: "Development",
        taskDescription: "",
        notes: "",
        workDate: todayKey(),
        startTime: "09:30",
        endTime: "18:00"
      });
      toast.success(variables.draft ? "Draft saved" : "Timesheet submitted", {
        description: variables.draft
          ? "You can resume editing from History."
          : "Your manager has been notified for approval."
      });
      buzz("done");
    },
    onError: (error: any, variables) => {
      // The server's missed-day refusal becomes the prompt, with the options it sent.
      const refusal = readMissedDayRefusal(error);
      if (refusal) {
        setMissedRefusal({ date: variables.values.workDate, options: refusal.options });
        showMissedPrompt({ field: refusal.field, message: refusal.message });
        return;
      }
      const message = error?.response?.data?.message ?? "Submission failed. Check required fields, time overlap, and max hours.";
      toast.error("Could not save timesheet", { description: message });
    },
    onSettled: () => {
      mutationLock.current = false;
    }
  });

  const saveOnce = (variables: { values: FormData; draft: boolean; faceVerificationId?: string }) => {
    if (mutationLock.current) return;
    if (!missedReasonReady()) return;
    mutationLock.current = true;
    mutation.mutate(variables);
  };

  const clearForm = () => {
    form.reset();
    setReturned(null);
    setFiles([]);
    setConfirmClear(false);
    toast.info("Form cleared");
  };

  const cancelDiscard = () => {
    setConfirmClear(false);
    closingSheet.current = false;
    if (blocker.state === "blocked") blocker.reset();
  };

  const confirmDiscard = () => {
    if (blocker.state === "blocked") blocker.proceed();
    else clearForm();
    setConfirmClear(false);
    if (closingSheet.current) setEntryOpen(false);
    closingSheet.current = false;
  };

  // Whether THIS user must pass a face check before submitting. Read from the server rather
  // than assumed, since it depends on the workspace policy plus a per-user override.
  const faceStatus = useFaceStatus();
  const [faceDialogOpen, setFaceDialogOpen] = useState(false);
  const [pendingValues, setPendingValues] = useState<FormData | null>(null);

  /** Submit path for "Submit for approval". Drafts bypass this entirely — they're private
   *  working state, and the server only gates SUBMITTED. */
  const requestSubmit = (values: FormData) => {
    // Before the face check, so a missing reason never spends a verification.
    if (!missedReasonReady()) return;
    if (faceStatus.data?.requiredForTimesheet) {
      setPendingValues(values);
      setFaceDialogOpen(true);
      return;
    }
    saveOnce({ values, draft: false });
  };

  const pickerFields = (
    <>
              {returned !== null && (
                <Alert variant="info">
                  <CircleAlert />
                  <AlertTitle>Returned entry, filled in again</AlertTitle>
                  <AlertDescription>Reason: {returned}</AlertDescription>
                </Alert>
              )}
              <section className="grid gap-4 sm:grid-cols-2 md:grid-cols-4">
                <FormField
                  control={form.control}
                  name="projectId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Project</FormLabel>
                      <Select value={field.value} onValueChange={(v) => { field.onChange(v); form.setValue("moduleId", ""); form.setValue("submoduleId", ""); form.setValue("ticketId", ""); }}>
                        <FormControl>
                          <SelectTrigger><SelectValue placeholder="Select project" /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {projects.data?.map((p: any) => (
                            <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="moduleId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Module</FormLabel>
                      <FormControl>
                        <SearchableSelect
                          aria-label="Module"
                          options={selectedProject?.modules ?? []}
                          value={field.value}
                          onChange={(v) => { field.onChange(v); form.setValue("submoduleId", ""); }}
                          disabled={!selectedProject}
                          placeholder={selectedProject ? "Select module" : "Pick a project first"}
                          searchPlaceholder="Search modules…"
                          emptyText="No modules match."
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="submoduleId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Submodule <span className="text-muted-foreground">(optional)</span></FormLabel>
                      <FormControl>
                        <SearchableSelect
                          aria-label="Submodule"
                          options={selectedModule?.submodules ?? []}
                          value={field.value || ""}
                          onChange={field.onChange}
                          disabled={!selectedModule}
                          placeholder={selectedModule ? "Optional" : "Pick a module first"}
                          searchPlaceholder="Search submodules…"
                          emptyText="No submodules match."
                          clearable
                          clearLabel="None"
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="ticketId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Ticket <span className="text-muted-foreground">(optional)</span></FormLabel>
                      <TicketPicker
                        tickets={openTickets.data ?? []}
                        modal={phone}
                        value={field.value || ""}
                        onChange={field.onChange}
                        disabled={!selectedProject}
                        placeholder={selectedProject ? "Search or pick a ticket…" : "Pick a project first"}
                      />
                      <FormDescription>Attribute this entry's hours to a bug or task for effort reporting. Type to search when the list is long.</FormDescription>
                    </FormItem>
                  )}
                />
              </section>

              <section className="grid gap-4 sm:grid-cols-2 md:grid-cols-4">
                <FormField
                  control={form.control}
                  name="activityType"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Activity</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {activityOptions.map((item) => (
                            <SelectItem key={item.id} value={item.name}>{item.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="workDate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Date</FormLabel>
                      <FormControl>
                        {/* Calendar instead of a native date input: identical in every browser,
                            and future dates are simply not selectable rather than rejected after
                            the fact. */}
                        <DatePicker
                          value={field.value ?? ""}
                          onChange={field.onChange}
                          maxValue={todayKey()}
                          // As far back as the workspace allows — the server refuses an older date, so
                          // the calendar simply does not offer it.
                          minValue={earliestDate}
                          placeholder="Pick the work date"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="startTime"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Start</FormLabel>
                      <FormControl>
                        <TimeField value={field.value ?? ""} onChange={field.onChange} aria-label="Start time" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="endTime"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>End</FormLabel>
                      <FormControl>
                        <TimeField value={field.value ?? ""} onChange={field.onChange} aria-label="End time" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </section>
    </>
  );
  const missedFields = (
    <>
              {missedRequired && (
                <div ref={missedRef}>
                  <MissedDayReasonFields
                    date={workDate}
                    options={missedOptions}
                    code={missedCode}
                    note={missedNote}
                    onCodeChange={(code) => {
                      setMissedCode(code);
                      setMissedError(null);
                    }}
                    onNoteChange={(note) => {
                      setMissedNote(note);
                      if (missedError?.field === "missedReasonNote") setMissedError(null);
                    }}
                    error={missedError}
                  />
                </div>
              )}
    </>
  );
  const writingFields = (
    <>
              <FormField
                control={form.control}
                name="taskDescription"
                render={({ field }) => {
                  const length = plainTextLength(field.value);
                  return (
                    <FormItem>
                      <RefinableRichText
                        refineField="timesheet_description"
                        refineLabel="task description"
                        label="Task description"
                        value={field.value}
                        onChange={field.onChange}
                        placeholder="What did you build, fix, document, or review? Use formatting to keep it scannable."
                        minHeight="min-h-36"
                        ariaLabel="Task description"
                        meta={
                          <span className={`text-xs font-normal ${length < 10 ? "text-destructive" : "text-muted-foreground"}`}>
                            {length} / min 10
                          </span>
                        }
                      />
                      <FormDescription>Supports bold, lists, headings, quotes, links — great for handoffs and audit clarity.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />

              <Controller
                control={form.control}
                name="notes"
                render={({ field }) => (
                  <FormItem>
                    <RefinableRichText
                      refineField="timesheet_notes"
                      refineLabel="notes"
                      label={<>Additional notes <span className="text-muted-foreground">(optional)</span></>}
                      value={field.value ?? ""}
                      onChange={field.onChange}
                      placeholder="Blockers, dependencies, follow-ups..."
                      minHeight="min-h-24"
                      ariaLabel="Additional notes"
                    />
                  </FormItem>
                )}
              />

              <FormItem>
                <FormLabel>Attachments</FormLabel>
                <FileDropzone files={files} onChange={setFiles} maxFiles={8} maxSizeMb={25} />
              </FormItem>
    </>
  );
  const capAlert = (
    <>
              {overCap && (
                <Alert variant="destructive">
                  <AlertTriangle />
                  <AlertTitle>Daily cap exceeded</AlertTitle>
                  <AlertDescription>
                    You've crossed the {MAX_DAILY_HOURS}-hour daily limit. Split the entry, reduce hours, or pick another date.
                  </AlertDescription>
                </Alert>
              )}
    </>
  );
  const dayMeter = (
                <div className="grid gap-2 text-sm">
                  <div className="flex items-center gap-2 font-semibold">
                    <Sparkles className="h-4 w-4 text-primary" />
                    This entry: <span className="text-primary">{total.toFixed(2)}h</span>
                  </div>
                  {offPrompt && dayTotal === 0 && (
                    <p className="text-xs font-medium text-foreground" data-testid="timesheet-day-off">
                      {offPrompt}. You can still log time if you worked.
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Already logged on <span className="font-semibold text-foreground">{workDate}</span>:{" "}
                    <span className="font-semibold">{dayTotal.toFixed(2)}h</span> · projected total:{" "}
                    <span className={overCap ? "font-bold text-destructive" : "font-semibold text-foreground"}>
                      {projectedDayTotal.toFixed(2)}h
                    </span>{" "}
                    <span className="text-muted-foreground/70">/ {MAX_DAILY_HOURS}h cap</span>
                  </p>
                  <Progress value={capPercent} className={overCap ? "[&>div]:bg-destructive" : ""} />
                </div>
  );

  const dialogs = (
    <>
      <FaceVerificationDialog
        open={faceDialogOpen}
        onOpenChange={(open) => {
          setFaceDialogOpen(open);
          if (!open) setPendingValues(null);
        }}
        context="TIMESHEET"
        actionLabel="submit this timesheet"
        onVerified={(verificationId) => {
          if (pendingValues) saveOnce({ values: pendingValues, draft: false, faceVerificationId: verificationId });
          setPendingValues(null);
        }}
      />

      <AlertDialog open={discardPromptOpen} onOpenChange={(open) => !open && cancelDiscard()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this timesheet entry?</AlertDialogTitle>
            <AlertDialogDescription>
              Your unsaved fields and attached files will be lost. Save a draft first if you want to resume this entry later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={cancelDiscard}>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDiscard}>Discard changes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {viewId && <TimesheetEntryDialog entryId={viewId} onClose={() => setViewId(null)} />}
    </>
  );

  const openAdd = (day: string) => {
    // A fresh form starts on the day picked; one with something typed in it stays as it is.
    if (!hasUnsavedChanges) form.reset({ ...form.getValues(), workDate: day });
    setEntryOpen(true);
  };

  const phonePage = phone && (
    <Suspense fallback={<Skeleton className="h-64" />}>
      <PhoneTimesheet
        userId={currentUser?.id ?? ""}
        today={todayKey()}
        earliest={earliestDate}
        day={phoneDay ?? todayKey()}
        view={phoneView}
        onDay={setPhoneDay}
        onView={setPhoneView}
        onAdd={openAdd}
        onOpenEntry={setViewId}
        unsaved={!entryOpen && hasUnsavedChanges}
        onContinue={() => setEntryOpen(true)}
        sheet={{
          open: entryOpen,
          onClose: () => {
            if (!hasUnsavedChanges) return setEntryOpen(false);
            closingSheet.current = true;
            setConfirmClear(true);
          },
          actions: {
            onClear: () => (hasUnsavedChanges ? setConfirmClear(true) : clearForm()),
            onDraft: form.handleSubmit((values) => saveOnce({ values, draft: true }), focusFirstInvalid),
            busy: mutation.isPending,
            blocked: overCap || total <= 0
          },
          form: (
            <Form {...form}>
              <form id="phone-entry-form" ref={formRef} className="grid min-w-0 gap-5" onSubmit={form.handleSubmit((values) => requestSubmit(values), focusFirstInvalid)}>
                {pickerFields}
                {missedFields}
                {writingFields}
                <div className="rounded-lg border border-border bg-muted/40 p-3">{dayMeter}</div>
                {capAlert}
              </form>
            </Form>
          )
        }}
      />
    </Suspense>
  );

  return (
    <>
    {phonePage || (
    <div className="grid gap-5">
      <PageHeader title="Timesheet entry" description="Capture daily work with hierarchy-aware selects, automatic hour calculation, and rich task notes." />

      <WeekDraftPanel />

      <Card data-tour="timesheet-form">
        <CardContent className="pt-6">
          <Form {...form}>
            <form
              ref={formRef}
              className="grid gap-6"
              onSubmit={form.handleSubmit((values) => requestSubmit(values), focusFirstInvalid)}
            >
              {pickerFields}

              {missedFields}

              <Separator />

              {writingFields}

              <Separator />

              <div className="grid gap-4 rounded-lg border border-border bg-muted/40 p-4 md:grid-cols-[1fr_auto] md:items-center">
                {dayMeter}
                <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap md:justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={mutation.isPending}
                    onClick={() => (hasUnsavedChanges ? setConfirmClear(true) : clearForm())}
                  >
                    <Eraser className="h-4 w-4" />Clear
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={mutation.isPending}
                    onClick={form.handleSubmit((values) => saveOnce({ values, draft: true }), focusFirstInvalid)}
                  >
                    <Save className="h-4 w-4" />Save draft
                  </Button>
                  <Button className="col-span-2 min-h-[44px] sm:col-span-1 sm:min-h-0" disabled={mutation.isPending || overCap || total <= 0}>
                    <Send className="h-4 w-4" />Submit for approval
                  </Button>
                </div>
              </div>

              {capAlert}

              <Alert variant="info" className="hidden md:flex">
                <CalendarClock />
                <AlertTitle>Tip</AlertTitle>
                <AlertDescription>
                  Use <kbd className="rounded border border-border bg-background px-1 text-[10px]">⌘ K</kbd> anywhere to jump back to this page — or to history, approvals, or reports.
                </AlertDescription>
              </Alert>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
    )}
    {dialogs}
    </>
  );
}

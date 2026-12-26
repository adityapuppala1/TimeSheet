# End-to-end HRMS and project management: audit, research and plan

Date: 2026-12-25. Branch: `V31-ats-hrms`. **Status: APPROVED by the owner on 2026-12-25, with every recommendation in
section 12.** Section 7.12 (AI) and the 20-screen mockup
were approved on 2026-12-25 too. Phase 1 is being built.

Builds on `2026-12-14-hrms-design.md`, which covers what is already live.

## 1. Summary

TimeSphere already covers the middle of the employee lifecycle well: onboarding from an accepted offer, HR profiles,
documents, policies, attendance, leave, probation, exits and a payroll hand-off. Project management, ticketing and
timesheets are mature.

The gaps are at the two ends and in the "grow" part in between:

| Lifecycle step | Today |
|---|---|
| Plan the workforce (departments, grades, positions, headcount) | Missing |
| Hire (requisitions, jobs, candidates, interviews, offers) | Missing |
| Join (pre-joiner, documents, checklist, convert to employee) | Built, with gaps: no candidate self-service, no letters, employee code typed by hand |
| Work (projects, tickets, sprints, timesheets, attendance, leave) | Built |
| Grow (goal sheets, reviews, ratings, improvement plans) | Mostly missing: only company goals and probation reviews exist |
| Support (HR helpdesk, assets, expenses) | Missing |
| Pay (salary records, increments, payslips) | Hand-off export only, by design |
| Leave the company (resignation, notice, clearance, F&F) | Built, with gaps: no asset return, letters or exit analytics |

The plan adds nine building phases. Each is switched off by default, has its own plan entitlement and settings, and ships
on its own.

Section 12 records the five decisions. The biggest: pay figures are stored encrypted, but salary is never calculated here.

## 2. What exists today

How this was checked: the database schema, API routes, permissions, navigation, settings screens, earlier specs and
trackers were read, and the code was searched for each missing module. The running app was not clicked through again.

### 2.1 Built

| Area | What it does |
|---|---|
| Roles and safety | HR and HR Admin roles, seven `hr:*` permissions, two-person approval for sensitive changes, field encryption, audited reveals, data access log |
| People | Directory, HR profile, people search, org chart, change requests |
| Documents | Encrypted store, document types, verification, expiry reminders, versions, storage quota |
| Policies | Library, AI-assisted drafts, versions, read-and-accept tracking, privacy notice |
| Onboarding | Pre-joiners (no paid seat), checklists and templates, convert to employee, seat headroom |
| Probation | Review checkpoints, manager reviews, confirm, extend, terminate |
| Exits | Resignation, notice, last working day, exit checklist, interview, F&F sign-off, automatic access removal |
| Attendance and leave | Punch, kiosk, sites, shifts, regularisation, overtime, comp-off, leave ledger, holidays, WFH, late marks |
| Payroll hand-off | Monthly lock with two people, provider export profiles (Keka, greytHR, Zoho, RazorpayX), change tracking |
| Retention | Legal holds, erasure with approval, "Download my data" |
| Project management | Projects, portfolios, tickets, sprints, timeline, workload, goals, change management, request forms, custom dashboards |

### 2.2 Incomplete

| # | Gap | Effect |
|---|---|---|
| I1 | Employee code is typed by hand when converting a joiner. The app only checks it is unique. | Mistakes and inconsistent codes |
| I2 | Department and designation are free text | "Engg" and "Engineering" count as two departments; no department head to route approvals to |
| I3 | A joiner cannot fill in anything before day one; HR does it for them | Slow onboarding |
| I4 | No letters (offer, appointment, confirmation, relieving) | Done outside the product |
| I5 | The Goals page is for company and project outcomes. It has no weights, self-rating or manager sign-off | Cannot be used as a goal sheet |
| I6 | None of the 12 custom dashboard widgets is about HR, and there is no HR dashboard | HR leaders have no overview |
| I7 | Shifts can be assigned, but there is no roster view, swap or publish step | Hard to use for shift-based companies |
| I8 | F&F tracks its sign-off status but has no payment deadline | See the labour code point in 3.2 |
| I9 | Roles are fixed, and no screen edits what a role may do | Large companies will ask for this |

### 2.3 Missing

Job requisitions, job posts, candidates, interviews, scorecards, offers, careers page, positions, grades, cost centres,
performance cycles, competencies, ratings, assets, expenses, salary records, HR helpdesk, confidential complaints and
surveys. A code search found no module for any of these.

### 2.4 Duplicated or overlapping, and what to do

| # | Overlap | Fix |
|---|---|---|
| D1 | Approvals sit in separate places: timesheets, HR changes, leave and attendance, changes, ticket deliverables | One **My approvals** page that lists them all. The existing pages stay and keep their rules |
| D2 | People appear in Users, People directory, My team and People search | Keep all, with clear jobs: Users = login and access, Directory = HR record, My team = manager view. Use one shared person card |
| D3 | HR rules sit in two settings tabs: probation length under Attendance, review days under People (HR) | Show each once, in the new HR settings layout, with a link from the old place |
| D4 | HR checklists, ticket checklists and project blueprints look similar | Leave them apart, since they serve different work. New HR modules reuse the HR checklist engine |
| D5 | A goal sheet module could become a second Goals feature | Extend Goals: a goal sheet line can link to an existing goal and show its measured progress |
| D6 | HR helpdesk could copy Tickets | Reuse the ticket look, SLA ideas and forms, but store HR cases separately. Tickets are visible by project, which is unsafe for HR matters |
| D7 | The People menu already has 13 entries | Regroup it before adding anything (section 5) |

## 3. Market and compliance research

### 3.1 What products used in India do

| Product | Confirmed from its own pages | What we take from it |
|---|---|---|
| Keka | Hiring with scorecards, scheduling and analytics; 360 reviews; OKRs; helpdesk with category owners; expense policies with approval chains; assets under Core HR | The overall module set; category owners for the helpdesk |
| greytHR | Employee number series by category (permanent, trainee, contract) that increment automatically; goal plans, review cycles, 360 feedback | Employee code series |
| Zoho People and Recruit | ID rules from joining date, department, location and so on; custom hiring pipelines; hired candidates pushed to onboarding; appraisal phases: goals, self, multi-rater, manager, normalisation, publish | ID rule builder, pipeline stages, appraisal phases |
| Darwinbox | Requisitions linked to core HR; offer approval; job board links; configurable workflows | Requisitions tied to the org structure |

Not confirmed: how Darwinbox handles positions. Its public pages do not say. The position design below follows the
Workday approach, where a position is approved before anyone is hired into it. Keka's help home page could not be opened.

### 3.2 Indian rules that shape the design

These come from law-firm and HR commentary, **not the statute text. Have counsel confirm each one.**

| Rule as reported | Effect on the product |
|---|---|
| The four Labour Codes have been in force since 21 Nov 2025, with central rules from 8 May 2026. State rules vary. | Keep legal values in settings, never fixed in code |
| Every employee must get an appointment letter with prescribed details (about 15 items) | Letter templates. New profile fields: parent's name, skill category, ESI number, Labour Identification Number |
| The prescribed details include Aadhaar, with consent | Conflicts with our rule to store only the last 4 digits. Ask counsel; no change until then |
| Final wages are due within two working days of leaving. Gratuity may have a separate deadline. | An F&F due date and alert, with the number of days in settings |
| Fixed-term staff qualify for gratuity after one year | Add a fixed-term employment type with a contract end date |
| Basic pay plus DA must be at least 50% of pay | A warning on offers and salary records |
| DPDP: main duties apply from 13 May 2027. Recruitment is reported to need no separate consent, though coverage of candidates is not explicit. | Candidate privacy notice, retention period, deletion and access requests |
| POSH: an Internal Committee at 10 or more employees, a 90-day inquiry limit and strict confidentiality | A restricted case type that only committee members can open |

### 3.3 Job boards

Naukri has no open API. Posting needs a paid Naukri subscription, Naukri's approval and a key from your account contact.
LinkedIn's requirements were not confirmed. **Version one therefore uses our own careers page, a shareable link for each
job, and CSV and résumé import.** Naukri comes later as an optional connector.

## 4. How it will be built

### 4.1 Approaches considered

| Approach | For | Against |
|---|---|---|
| A. One general workflow engine for everything | Most flexible | Very large, hard for small companies to configure, risks today's flows |
| B. Separate logic in each module | Quick for the first module | Approvals and reminders rebuilt eight times |
| **C. Small shared engines with thin modules (recommended)** | Matches how HRMS is built today; each module ships alone | Less flexible than A |

With C, two engines exist already (checklists and two-person approval). We add three:

1. **Approval chains.** An ordered list of steps. Each step goes to the reporting manager, department head, hiring
   manager, HR, or a named person. A step can have a condition (such as "not in budget"), a time limit and an escalation.
   If nobody matches a step, it goes to a named fallback. Nobody approves their own request.
2. **Letters.** Templates with merge fields, rendered to PDF and saved to the person's encrypted documents.
3. **Number series.** Safe counters for employee codes, requisitions, jobs, offers, assets and cases.

### 4.2 Rules that protect what works today

- Every database change only adds. No existing column, route or permission is removed or renamed.
- Every module needs the plan entitlement **and** a workspace switch, and the switch starts off.
- Leave, timesheet, attendance and change approvals keep their current logic.
- Department and designation text stays and is kept in step with the new lists, so reports and imports still work.
- Existing test suites must pass before each phase is accepted.
- A plan downgrade stops new records but never hides or deletes old ones.

## 5. Navigation

| Group | Pages |
|---|---|
| **My space** (everyone) | My profile, My goals, My reviews, My expenses, My assets, HR help |
| **Team** (managers) | My team, My approvals, Team goals, Team reviews, Attendance, Leave |
| **Hiring** | Hiring dashboard, Requisitions, Jobs, Candidates, Interviews, Offers |
| **People** | HR dashboard, Directory, Organisation, Onboarding, Performance, Assets, HR cases, Exits, Payroll |
| **HR admin** | Documents, Policies, Templates, Retention, Access log, HR settings |

Work, Plan, Analytics, Administration and Configuration stay as they are. People see only what their role and the
workspace switches allow. Old links keep working.

## 6. Who can do what

New role: **Recruiter**. Hiring manager, interviewer, reviewer and case handler are **assignments**, not roles: someone
gets access to one job, one interview or one review because they were put on it.

| | Employee | Manager | Recruiter | HR | HR Admin | Super Admin |
|---|---|---|---|---|---|---|
| Organisation and positions | See org chart | See own team's | See open positions | Edit | Edit, set budget | All |
| Requisition | - | Raise | Work on approved ones | Raise, view | Approve | Approve |
| Candidates | Refer | Own jobs only | Full, for assigned jobs | View all | All, delete | All |
| Interview feedback | If assigned | If assigned | View after submitting | View | View | View |
| Offers | - | Recommend | Prepare | Prepare | Approve | Approve |
| Onboarding | Own tasks | Tasks for own team | Hand over | Run | Run, configure | All |
| Goal sheet | Own | Approve and rate team | - | View | Configure, reopen | View |
| Calibration | - | Take part if invited | - | Prepare | Run, publish | View |
| HR cases | Own | Own | Own | Assigned categories | All except restricted | All except restricted |
| POSH cases | Raise | Raise | Raise | Committee members only | Committee members only | Committee members only |
| Assets | Own | See team's | - | Issue, return | Configure | All |
| Expenses | Own | Approve team | - | View | Configure policy | All |
| Salary figures | Own | Off by default | Own offers only | With permission | Yes | Yes |

The existing rule stays: the plain **Admin** role sees no HR data. New permissions keep the `hr:` prefix, so the current
Admin exclusion, audit hiding and email privacy rules can be reused for them.

## 7. Modules

Each module lists its flow, form fields, screens and numbers, and settings. `*` marks a required field.

### 7.1 Organisation and positions

**Flow:** Draft position → approval chain → Open → Filled → Vacant (when the holder leaves) → Frozen or Closed.

| Form | Fields |
|---|---|
| Department | Name*, code*, parent, head*, cost centre, active |
| Designation | Title*, code, grade, job family, default job description |
| Grade | Name*, order*, default notice and probation, optional pay range |
| Position | Title*, department*, designation*, grade, site*, reports-to position, employment type*, budgeted (yes/no)*, target date, replacement for, reason* |

- **Screens:** department tree, position list, org chart with vacancies, headcount plan by department and quarter.
- **Numbers:** approved against filled headcount, vacancies, average days vacant, manager span.
- **Settings:** use positions (off, optional or required), approval chain, who may exceed budget.
- **Existing data:** a guided screen groups today's free-text departments and suggests matches. HR confirms before anything
  is linked.

### 7.2 Employee code generation

- **Rule builder:** prefix, separator, year, department or site code, employment type, digits, start number, yearly reset.
  Example: `ACME-26-0042`. A live preview shows the next code.
- **Series:** one default, with optional series per employment type or site.
- **When assigned:** at conversion to employee, inside the same transaction, so two people can never get the same code.
- **Rules:** existing codes never change, a code is never reused, and HR Admin can override with a reason. Manual entry
  remains the default until a series is switched on.

### 7.3 Hiring (ATS)

**Flow**

```
Requisition → approval → Job opened → Candidates → Screening → Interviews → Decision
   → Offer → offer approval → Accepted → Pre-joiner (existing) → Employee (existing)
```

"Accepted" creates the pre-joiner record that exists today, so hired candidates follow the current onboarding route.

| Form | Fields |
|---|---|
| Requisition | Position or title*, department*, site*, openings*, employment type*, reason (new or replacement)*, replaced person, target date*, experience range*, must-have skills*, justification*, budget range, hiring manager*, recruiter |
| Job | Public title*, description*, skills, experience, location and work mode*, pipeline*, interview plan*, screening questions, visibility (public, internal, link only)*, closing date |
| Application (public) | Name*, email*, phone*, résumé*, current company and title, total experience, notice period, location, expected pay (optional), screening answers, privacy notice* |
| Referral | Candidate name*, email*, résumé*, job*, relationship, note |
| Interview | Round*, interviewers*, date and time*, mode*, link or place, scorecard* |
| Scorecard | Rating per skill*, evidence per rating*, strengths, concerns, recommendation (strong yes, yes, no, strong no)* |
| Offer | Designation*, grade, joining date*, site*, manager*, employment type*, pay details (decision 1), expiry date*, letter template* |
| Rejection | Reason from a list*, internal note, email the candidate (yes/no) |

- **Screens:** requisition list, job page, candidate board and table, candidate page (résumé, timeline, feedback, emails),
  my interviews, offers, careers page, talent pool.
- **Numbers:** open jobs, candidates per stage, stage conversion, time to hire, time to fill, source results, offer
  acceptance, overdue feedback.
- **Settings:** pipelines and stages, scorecards, rejection reasons, sources, email templates, approval chains for
  requisitions and offers, careers page on or off, candidate retention period, repeat application waiting period.
- **Safeguards:** interviewers cannot see others' feedback until they submit their own. Duplicates are matched on email and
  phone. The public form is rate limited and virus scanned. Candidates take no paid seat.
- **AI (off by default):** see section 7.12. AI never scores, ranks or rejects anyone.

### 7.4 Onboarding (extend)

- **Candidate portal:** an expiring private link where the joiner accepts the offer, fills in their details, uploads
  documents and reads policies. No login or seat.
- **Letters:** offer, appointment, confirmation, relieving and experience.
- **Checklist additions:** issue assets, buddy, first-week plan, 30/60/90-day goals.
- **Background check:** status and report upload only. Vendor links come later.
- **Numbers:** joining this month, checklist completion, overdue tasks by owner, documents pending, joiner drop-outs.
- **Settings:** portal on or off, link expiry, required fields and documents by employment type, letter templates.

### 7.5 Goal sheets and performance

**Flow**

```
HR opens a cycle → employee drafts goals → manager approves → check-ins → self review
   → peer feedback (optional) → manager review → calibration → HR publishes → employee acknowledges
```

| Form | Fields |
|---|---|
| Cycle | Name*, period*, who is included*, phases with dates*, rating scale*, weights for goals and competencies* |
| Goal | Title*, description, category (KRA), weight %*, measure and target*, due date*, linked company goal or project |
| Check-in | Progress*, status (on track, at risk, off track)*, comment |
| Self review | Achievement and rating per goal*, competency ratings, highlights, support needed |
| Manager review | Rating and comment per goal*, competency ratings*, overall rating*, promotion suggestion, development plan |
| Peer feedback | Strengths*, improvements*, optional ratings, anonymous or named (set per cycle) |
| Improvement plan | Reason*, targets*, review dates*, support offered*, outcome* |

- **Rules:** weights must total 100%. Approved goals lock, and changes need the manager's approval. HR Admin can reopen a
  sheet with a reason. Ratings stay hidden until published.
- **Link to project work:** the reviewer can see approved hours, tickets closed and on-time rate as context. These never
  set a rating automatically.
- **Screens:** my goal sheet, team goals, review form with the goal sheet beside it, calibration grid, cycle progress.
- **Numbers:** goal sheets submitted and approved, reviews done by phase, rating spread by department, overdue reviews.
- **Settings:** rating scales, competencies by grade, phases on or off, rating guide curve (guidance only, never forced),
  who sees ratings, reminders.

### 7.6 HR helpdesk and confidential cases

- **Flow:** New → Assigned → Waiting for employee → Resolved → Closed (can be reopened).
- **Fields:** category*, subject*, details*, priority, attachments, raise for someone else (HR only).
- **Categories:** payroll, leave, documents, benefits, letters, IT and general, each with an owner and target time.
- **POSH and grievance cases:** visible only to named committee members, not even to Super Admins. Shows statutory dates.
  No case details in email, search or AI.
- **Limit on that promise:** someone with direct database access could still reach stored records, so these fields are
  encrypted and every opening is logged.
- **Numbers:** open cases, target time met, average time to resolve, cases by category, satisfaction.
- **Settings:** categories, owners, target times, escalation, committee members.

### 7.7 Assets

- **Flow:** In stock → Issued (employee confirms) → Returned → Repair, Lost or Retired.
- **Fields:** type*, asset number (automatic), make and model, serial number*, purchase date and cost, warranty end,
  condition*, site.
- **Links:** onboarding creates the issue task, and an exit lists everything to return before clearance.
- **Numbers:** issued and in stock, warranty ending, not returned by leavers.
- **Settings:** asset types, which types each designation gets, confirmation text.

### 7.8 Expenses

- **Flow:** Draft → Submitted → Manager → Finance approver → Approved → Marked paid.
- **Fields:** claim title*, project or cost centre, then per line: date*, category*, amount*, currency*, receipt (above a
  set limit)*, note, billable to client.
- **Checks:** category limits, late claims, possible duplicate receipts.
- **Numbers:** waiting, approved not paid, spend by category, project and department.
- **Settings:** categories and limits, receipt limit, claim window, approval chain. Project costs feed the project budget.

### 7.9 Compensation (approved, decision 1)

- Encrypted salary records with effective dates and history: annual CTC, components, reason and approver.
- Increment and promotion proposals from a review cycle, checked against budget, with two-person approval.
- A warning when basic pay plus DA is under the set percentage.
- **No tax, PF, ESI or payslip calculation.** Approved figures go to the payroll provider in the existing export.

### 7.10 Exits (extend)

- Clearance by department (IT, finance, admin, manager), including asset return and open expenses.
- F&F due date with alerts, the number of days being a setting.
- Handover list from the person's open tickets, projects and approvals, with a new owner for each.
- Relieving and experience letters. The position becomes Vacant and can start a replacement requisition.
- **Numbers:** attrition rate, reasons, early leavers (under one year), F&F on time.

### 7.11 Workforce management (extend)

- Weekly roster by team with publish, swap requests and cover warnings.
- Later: short surveys, a training register and announcements.

### 7.12 AI in People (added and approved 2026-12-25)

**Principle:** AI does the reading, drafting and chasing. People make every decision about a person.

| Module | What AI does | Benefit | Phase |
|---|---|---|---|
| Organisation | Suggests matches for old free-text departments | Faster clean-up | 1 |
| My approvals | Gathers the facts for each request (clashes, budget, limits), with no recommendation | Less looking things up | 1 |
| Requisitions and jobs | Drafts the job description and flags wording that may put people off | Faster, fairer job posts | 2 |
| Applications | Reads the résumé into the form; the candidate checks it | Less typing for candidates and recruiters | 3 |
| Candidates | Shows where the résumé supports each requirement, with page and line; drafts updates | Quicker reading, fewer silent waits | 3 |
| Interviews | Suggests questions for uncovered skills; tidies the interviewer's notes | More consistent interviews | 4 |
| Offers | Drafts letter wording; summarises the results of fixed rule checks | Fewer mistakes in letters | 4 |
| Joining | Checks that a photo is readable and the name matches; answers joining questions from company guides | Fewer resubmissions | 5 |
| Performance | Suggests measurable goal wording; drafts comments with a source for each claim; lists missing evidence | Better written reviews | 6 |
| Helpdesk | Answers from published policies with the section cited; drafts replies; suggests a category | Fewer repeat questions for HR | 7 |
| Expenses | Reads the receipt into the form | Less typing | 7 |
| Exits | Drafts the handover list from open work; groups exit themes only when at least five people are included | Smoother handovers | 8 |
| HR dashboard | Writes a short briefing from counts and due dates; answers questions about reports the person may already see | Quicker start to the day | 9 |

Asset warranty dates, expense limits, duplicate checks and due dates use plain rules, not AI. Rules give the same answer
every time and cost nothing.

**AI never does these. They are not settings:**

- score, rank, shortlist or reject a candidate
- suggest a performance rating, a promotion or pay
- predict who will resign
- read emotion, voice or video
- read confidential cases, health details, bank details, ID numbers or pay
- send a message or change a record without a person confirming

**Why these limits**

- A University of Washington study (2024) found that language models ranking résumés favoured white-associated names
  about 85% of the time. A follow-up (2025, 528 people) found that reviewers shown severely biased AI picks followed them
  about 90% of the time. A person in the loop is therefore not enough if AI ranks first.
- The EU AI Act treats AI used for recruitment, promotion, termination and monitoring as high-risk. Those duties are
  reported as postponed to 2 December 2027. This matters for customers who hire in the EU.
- India's AI governance guidelines (November 2025) are not binding, but ask for human oversight and audit trails.

Several competitors do offer AI résumé scoring. Not matching them is a deliberate choice.

**How it is built**

- Reuses what exists: the capability registry and policies, proposals that a person applies, usage limits and logging,
  the Ask AI panel, and the local model option (Ollama).
- HR capabilities stay at "Suggests, you decide". The higher automation levels are not offered for them.
- Each capability has a fixed list of fields it may read, enforced on the server, and runs with the viewer's own
  permissions. Today Ask AI has no HR data tools; that stays true until a capability is built and reviewed.
- Résumé reading for evidence removes name, photo, age, gender, address and college first. This lowers bias but cannot
  remove it, because wording can still hint at identity.
- Résumés, receipts and candidate text are untrusted input: instructions hidden inside them must have no effect. Each
  capability is tested for this.
- Every AI result shows its source, can be edited or ignored, and is logged with whether it was used. The page works
  fully with AI off or unavailable.
- Candidates are told on the careers page where AI helps.

**Settings:** one switch per capability (all off at first), which model handles HR data, usage logging, the candidate
notice, and monthly use and cost.

## 8. Dashboards and reports

| Who | Dashboard shows |
|---|---|
| Employee | My tasks, goals, leave balance, open requests, policies to accept |
| Manager | Approvals waiting, team goals and reviews, who is away, open positions, probation due |
| Recruiter | My jobs, candidates needing action, today's interviews, overdue feedback, offers expiring |
| HR | Joiners, leavers, documents pending, overdue tasks, open cases, probation due |
| HR Admin and leaders | Headcount trend, attrition, vacancies, hiring funnel, review progress, rating spread |

**Report library:** headcount, joiners and leavers, vacancies, hiring funnel, time to fill, source results, goal and
review completion, ratings, cases, assets, expenses, attrition, F&F on time. All have filters and CSV export, respect
permissions and log each download. Scheduled email delivery reuses the current report subscriptions. Groups under five
people are hidden in sensitive reports.

## 9. Settings

Workspace settings → **People (HR)** becomes a section with sub-pages. HR Admins reach the same screens from HR settings.

| Sub-page | Contents |
|---|---|
| Modules | Switches, "not in your plan" labels, setup checklist |
| Organisation | Departments, designations, grades, cost centres, positions |
| Numbering | Employee codes and other number series, with preview |
| Approval chains | Steps, conditions, time limits, escalation, with a "who would this go to?" test |
| Hiring | Pipelines, scorecards, sources, reasons, careers page, retention |
| Onboarding and letters | Portal, required fields, letter templates, checklists |
| Performance | Rating scales, competencies, cycle templates, visibility |
| Helpdesk | Categories, owners, target times, committee |
| Assets and expenses | Types, limits, categories, approvers |
| Exits and probation | Notice, probation, clearance, F&F days (brings today's two places together) |
| AI in People | A switch per AI feature, model for HR data, usage log, candidate notice, use and cost |
| Privacy | Retention periods, candidate notice, access log |

Every save is logged with old and new values. Changes apply to new records; anything in progress keeps the rules it
started with. New emails get on/off switches in Email channels and editable templates.

## 10. Plan tiers (proposed)

| Module | Starter | Team | Enterprise |
|---|---|---|---|
| Organisation, employee codes | - | Yes | Yes |
| Positions and headcount budget | - | - | Yes |
| Hiring | - | Yes, up to 5 open jobs | Unlimited |
| Performance | - | Goal sheets and simple reviews | Adds 360 feedback, calibration, improvement plans |
| HR helpdesk, assets | - | Yes | Yes |
| POSH cases | - | Yes | Yes |
| Expenses, compensation | - | - | Yes |

The platform console can override each one per customer, as it does today.

## 11. Build order

| Phase | Delivers | Needs |
|---|---|---|
| 1. Foundations | Departments, designations, grades, employee codes, approval chains, My approvals, menu regrouping, settings layout | - |
| 2. Positions | Positions, headcount plan, requisitions | 1 |
| 3. Hiring core | Jobs, candidates, pipeline, careers page, referrals, Recruiter role | 2 |
| 4. Interviews and offers | Scheduling, scorecards, offers, letters, hand-over to onboarding | 3 |
| 5. Joining | Candidate portal, appointment letters, assets | 4 |
| 6. Performance | Goal sheets, cycles, reviews, calibration, improvement plans | 1 |
| 7. Support | HR helpdesk, confidential cases, expenses | 1 |
| 8. Exits and pay records | Clearance, F&F due date, handover, letters, compensation records | 5, 7 |
| 9. Insights and roster | HR dashboards, report library, shift roster, attrition | All |

Each phase gets its own detailed spec, screens approved by you, tests, a security review, a check in the running app,
help articles and a changelog entry. Basic numbers for each module ship with that module; phase 9 adds the combined view.
Positions are optional, so a small company can raise a requisition without them.

**Not planned:** payroll and tax calculation, a general workflow designer, native mobile apps, AI that scores people,
learning courses, benefits marketplaces. Naukri, background check and e-signature connectors come after phase 9.

**Main risks**

| Risk | How it is handled |
|---|---|
| The public careers page and portal open new entry points | Rate limits, virus scan, expiring links, separate security review |
| Linking free-text departments goes wrong | HR confirms matches; the original text is kept |
| Too many settings for small companies | Working defaults and a setup checklist |
| Legal points are second-hand | Values are settings; counsel confirms before launch |
| Scope | Phases ship separately, so you can stop or reorder after any of them |

## 12. Decisions

**All five recommendations below were accepted by the owner on 2026-12-25.**

1. **Salary data.** The earlier design said no salary figures in the product, but offers and increments need them.
   *Recommended:* store encrypted pay figures and keep calculation with the payroll provider. Alternatives: store none,
   which leaves offer letters without pay details, or build full Indian payroll as a separate project.
2. **Order.** *Recommended:* hiring first, as in section 11. Performance (phase 6) can move to straight after phase 1 if
   you have a review season coming up.
3. **Recruiter role.** *Recommended:* add this one role and use assignments for the rest. The alternative is
   customer-defined roles, a larger change that touches every permission check.
4. **POSH cases hidden from Super Admins.** *Recommended:* yes, committee members only.
5. **Plan tiers.** Are you happy with the split in section 10?

## 13. Mockups after approval

HR dashboard, department tree and positions, employee code builder, approval chain editor, My approvals, requisition form,
candidate board, candidate page, scorecard, offer, careers page, candidate portal, goal sheet, manager review, calibration
grid, HR helpdesk, assets, expenses, the new settings layout and AI in People. Each will use the current theme and components, in light
and dark, on desktop and phone.

## 14. Sources

- greytHR: [employee number series](https://www.greythr.com/help-admin/employee-settings/employee-number-series-setup/), [performance guide](https://www.greythr.com/help-admin/performance-management/performance-management-system-guide)
- Zoho: [employee ID rules](https://help.zoho.com/portal/en/kb/people/administrator-guide/settings/employee-information/articles/employee-id-generation), [appraisal process](https://help.zoho.com/portal/en/kb/people/administrator-guide/performance/operations/articles/apprisal-process), [hiring pipeline](https://help.zoho.com/portal/en/kb/recruit/talent-management/hiring-pipeline/articles/hiring-pipeline-in-zoho-recruit), [Recruit to People](https://help.zoho.com/portal/en/kb/people/administrator-guide/marketplace/zoho-integrations/articles/zoho-people-integration-with-zoho-recruit)
- Keka: [HR software](https://www.keka.com/hr-software/), [ATS](https://www.keka.com/applicant-tracking-system), [helpdesk](https://help.keka.com/admin/understanding-kekas-helpdesk), [expenses](https://help.keka.com/hc/en-us/articles/39946616084625-Overview-of-Expenses-Travel), [core HR](https://help.keka.com/admin/core-hr)
- Darwinbox: [recruitment](https://explore.darwinbox.com/lp/recruitment). Workday: [create position](https://doc.workday.com/admin-guide/en-us/manage-workday/business-processes/business-processes-guidelines/create-position-business-process-guidelines.html)
- Labour codes: [Littler](https://www.littler.com/news-analysis/asap/indias-labor-law-overhaul-snapshot-key-changes), [OSH rules checklist](https://www.incorpx.io/blog/osh-central-rules-2026-employer-checklist), [appointment letters](https://www.indianhrm.com/guides/appointment-letter-mandatory-labour-codes), [implementation dates](https://blog.ipleaders.in/labour-codes-2026-implementation/)
- DPDP: [Fisher Phillips](https://www.fisherphillips.com/en/insights/insights/indias-new-data-privacy-rules-are-here). POSH: [Keka's summary](https://www.keka.com/compliance/acts/posh-act), [inquiry handbook](https://en.vikaspedia.in/viewcontent/women/women-safety/handbook-on-inquiry-procedure-for-the-ic-under-the-posh-act?lgn=en)
- Naukri: [Ashby's integration notes](https://docs.ashbyhq.com/naukri), [API overview](https://jobspipe.dev/blog/naukri-api)

**AI (section 7.12)**

- University of Washington, résumé ranking bias, 2024: https://www.washington.edu/news/2024-10-31/ai-bias-resume-screening-race-gender
- University of Washington, people mirror biased AI, 2025: https://www.washington.edu/news/2025-11-10/people-mirror-ai-systems-hiring-biases-study-finds
- EU AI Act dates (commentary): https://cdp.cooley.com/digital-ai-omnibus-delays-key-deadlines-introduces-new-rules/
- India AI guidelines (commentary): https://chambers.com/practice-guides/guides/artificial-intelligence-2026/india
- Zoho agentic HR (vendor comparison, not verified): https://www.digitalapplied.com/blog/zoho-zia-hr-agentic-workforce-2026-back-office-analysis

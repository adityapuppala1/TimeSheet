# Salary and tax (India)

Design: `../specs/2026-12-26-buddy-chat-and-next-modules.md`, section 7. Worked examples:
`../specs/2026-12-28-salary-and-tax-worked-examples.md`.

**Not checked by a payroll professional.** The module stays off until the conditions at the end are met. Tables, routes and
screens begin only after this plan is approved.

## Goal

A company in a supported Indian state can work out salaries, deductions and tax itself, and a person can check every figure
line by line. The program moves no money, files nothing, gives no tax advice, and uses no AI in a calculation. Companies
that use a payroll provider keep the export they have.

## Steps

| Step | Content |
|---|---|
| 0 Engine | Calculation only, without database or screens. Built, with worked examples and tests. |
| 1a Server | Rules, set-up, monthly run, approval, corrections |
| 1b Screens | Set-up, run, person's result, check list |
| Review | Security and money review |
| 2a Server | Declarations, proofs, comparison of the regimes, tax through the year |
| 2b Screens | Own tax page, checking of proofs |
| Review | Security review |
| 3a Server | Payslips, files, journal, final settlement, bonus, year end |
| 3b Screens | Outputs, settlement, own payslips |
| Review | Final review of the whole module, trial on invented data |

Migrations: prefix `20270220`, additive, tested on MySQL 8.4 and MariaDB 10.4.

## Decisions: calculation (built in step 0)

| Topic | Decision |
|---|---|
| Money | Whole paise and exact fractions. Never floating point. Each rule states its rounding. |
| Rates | Never in the program. Dated entries with source and approval are passed in. |
| Missing, unapproved or double entry | The calculation stops and names the rule. A draft beside an approved entry also stops it, because somebody thinks the rule is different. |
| Two rates in a month | PF and ESI are shared out by days, if the approved entry allows it. Any other rule that changes inside a month stops the calculation. |
| States | A state without approved entries is refused. A state without the tax needs an approved entry that says "none". |
| Pay by days | Calendar days only: monthly amount x paid days / days of the month |
| Wages | Each part of the pay has a class, chosen by a person. Excluded parts above the limit are added back. Nothing is guessed from a name. |
| Recoveries and loans | After the deductions required by law, within the limit for deductions. The rest is carried forward. Never from gratuity or repaid expenses. |
| Below zero | Net pay is never negative. If the required deductions are more than the pay, the result shows what is owed, and why. |
| Explanation | Every line shows its sum in words and the entries it used |
| Result | Holds the engine's version, the rule numbers and "Not checked by a payroll professional" |
| Not supported, so it stops | No PAN, pension on higher wages, piece-rated and seasonal gratuity, half-yearly professional tax, a tax claim the entry doesn't name |

# Part 1: set-up and monthly run

## Decisions

| Topic | Decision |
|---|---|
| Where rules live | One central list for the installation, kept by the platform owner, because the law is the same for all customers. A workspace sees it, with its sources, and can't change it. |
| Approving a rule | One person enters it, another approves it and records which professional confirmed it. An approved entry is never edited: it gets a last day or is withdrawn, and a new one follows. |
| Rule withdrawn after use | Every month that used it is listed. Nothing is changed by itself. |
| Company policy | Rounding, loan interest and leave encashment are entries of the workspace, approved by two people in the same way |
| Registrations | PF, ESI, professional tax and welfare fund numbers, PAN and TAN, for each company and state. Sealed. |
| State | From the person's work site, with an exception for a person from a date. Without a state the person is refused, not guessed. |
| Salary structure | The approved pay record stays the only source of pay. Its lines get a class for wages, tax and professional tax. A line without a class stops that person. |
| Yearly to monthly | One twelfth, with any rounding difference in one line that the set-up names |
| Provider or own calculation | A setting from a month on. Never both for one month. |
| Start | The run of month M starts only after its attendance and leave month is locked and approved. It reads that fixed snapshot. |
| Late changes | Bonus, incentive, expenses, recoveries and loans are read when the run is worked out. A change afterwards marks the run as out of date, and it can't be approved. |
| Expenses | A batch is paid by salary OR by the present export. The batch records which, so nothing is paid twice. |
| Refused people | Listed with the reason. The run can't be sent until each is solved or left out with a written reason. |
| Prepare and approve | One person prepares and sends. A different one approves. The same person can never do both, including administrators. The approver approves exactly the figures shown: a fingerprint of the run must match. |
| Own pay | Whoever prepares or approves can't open their own line on staff pages, and doesn't enter their own changes |
| Locked month | An approved run is never edited, recalculated or deleted. The database has no path for it. |
| Paid | A person records the date and reference after paying outside the program |
| Corrections | The old month is worked out again with ITS rules and the corrected facts. The difference goes into the next open month. An earlier correction counts as already paid. Income tax is estimated again in the current month. |
| Paid too much | Becomes a recovery within the limit. Contributions paid too high are listed for the professional and not taken back by themselves. |
| Attendance reopened | Allowed as today. The approved run stays. The difference shows as a proposed correction. |
| Unusual changes | A list before sending: net pay up or down by more than a set percent, first and last pay, zero pay, new bank details, changed pay, changed rule, deductions above the limit, owed amounts. Each shows the reason found, or "no reason found", which needs a note. The approver sees the same list. |

## Data

| Table | Content |
|---|---|
| Control: `PayrollRule` | Kind, scope, first and last day, values, source, state, who entered and approved, name of the professional |
| `SalarySettings` | Switches, first month, thresholds, pay date |
| `SalaryPolicy` | Dated company rules, with approval |
| `SalaryRegistration` | Numbers for a company and state, sealed |
| `SalaryPartClass` | Class of each pay line, with approval |
| `SalaryPerson` | PF, pension and ESI membership with dates, state exception, tax group. PF and ESI numbers sealed. |
| `SalaryLoan`, `SalaryRecovery` | Amounts sealed, ground, written agreement, balance history |
| `SalaryRun` | Month, version, state, snapshot of the attendance month, fingerprint, who prepared, approved and paid |
| `SalaryResult` | One person in one run. The input and the result with explanation, sealed. Rule numbers and engine version in clear. |
| `SalaryCorrection` | Old month, new month, reason, sealed difference |

Amounts are sealed with the existing HR encryption, tied to workspace, person and record, and left out of every ordinary
query. Totals are worked out when needed. No amount appears in a log, email, audit line or error text.

## Access

| Permission | May |
|---|---|
| `hr:salary:prepare` | Work out and send a run, enter loans and recoveries |
| `hr:salary:approve` | Approve or send back |
| `hr:salary:setup` | Set-up. Its changes need a second person. |
| `hr:salary:view` | Look at results and totals |
| Everybody | Own approved results only |

None of them is part of a role by default, and `hr:pay` doesn't include them. Managers see no salary results. An
unknown person and a person who may not be seen both give "not found". Every opening of a person's result is recorded.
The module needs the plan, the platform's switch, the workspace's switch, and pay records and payroll months.

## Routes

| Route | Use |
|---|---|
| `/platform-admin/payroll-rules` | List, enter, approve, withdraw |
| `/hr/salary/setup/...` | Settings, policy, registrations, classes, people |
| `/hr/salary/loans`, `/hr/salary/recoveries` | Enter, change, close |
| `/hr/salary/runs` | List, start |
| `/hr/salary/runs/:id` | Summary, check list, `calculate`, `send`, `approve`, `send-back`, `mark-paid` |
| `/hr/salary/runs/:id/people/:userId` | Result with explanation |
| `/hr/salary/corrections` | Proposed, accept, reject with a reason |

A run is worked out in the background in small groups. Sending the same request twice changes nothing. A new
calculation replaces the old one as a whole.

## Screens

| Screen | Content |
|---|---|
| Platform admin: payroll rules | List by rule and state, gaps, drafts, last check, source |
| Workspace settings: Salary | Set-up as a list of steps, with what is still missing |
| People HR: Salary runs | Months, state, next step, and who must do it |
| Run | Totals, refused people, unusual changes, people |
| Person's result | Payslip view, and "How was this worked out?" line by line |

Every screen shows "Not checked by a payroll professional" until the platform owner has recorded the professional's approval.

## Tests

Engine: worked examples, special cases, 400 invented months with rules that must always hold, and a check that no rate is in the
program. Server: every route against every role; the same person prepares and approves; two approvals at once; changed
figures after sending; own line; another workspace; approved run can't be changed; correction of a correction; expenses
paid once; stop in the middle of a calculation; no amount in logs. Both databases. A month with 2,000 people.

# Part 2: tax and declarations

## Decisions

| Topic | Decision |
|---|---|
| Regime | The new regime applies unless the person chooses the old one. Choice with date. Last day for changes is a setting. |
| Comparison | Both regimes on the person's own figures, with the sums. The page says it isn't advice and recommends nothing. |
| Declaration | Only claims that the approved entry names. In the year the declared amounts count; from a set date only proven ones. |
| Proofs | Files in the encrypted HR store, scanned for viruses. HR accepts an amount, part of it, or refuses with a reason. |
| Who checks | `hr:salary:proofs`, separate from preparing a run. Nobody checks their own. |
| Earlier employer | Income, tax and professional tax of the year, entered by the person with a proof |
| Tax each month | Tax of the year, less what was deducted, shared over the months left. The method is part of the approved entry. |
| Changes | Count from the next run. Approved months stay. |
| No PAN | The person is refused until a professional has decided the rule |
| Late months | Tax for a month follows the day of payment. Salary of March that is paid in April needs a decision (see questions). |
| Rent and perquisites | House rent exemption, company car, loans at low interest and other perquisites are not worked out until their official rules are confirmed. Until then HR enters an amount that a professional has confirmed. |

## Data, access, routes, screens, tests

| Topic | Content |
|---|---|
| Data | `SalaryTaxChoice`, `SalaryDeclaration`, `SalaryClaim` (declared and accepted amount, sealed), `SalaryProof`, `SalaryPreviousIncome`. PAN of a landlord sealed. |
| Access | The person: own. `hr:salary:proofs`: claims and proofs, no pay results. |
| Routes | `/hr/salary/me/tax`, `/me/tax/compare`, `/me/tax/declaration`, `/me/tax/proofs`; `/hr/salary/declarations`, `/:id/decide` |
| Screens | My tax: choice, comparison, declaration, proofs, tax so far. HR: list of proofs to check, with last day. |
| Tests | Both regimes at every step of the slabs, rebate and surcharge; ages 60 and 80; claims over the limit; change of regime; earlier employer; twelve months together give the year's tax; proof files of others can't be opened |

# Part 3: outputs and exits

## Decisions

| Topic | Decision |
|---|---|
| Payslip | From the approved result only. PDF made when asked for, not sent by email: the email says that it is ready, without amounts. |
| Files | PF, ESI, professional tax, tax statement data, bank payment list and accounting journal. Each is a file for a person to check and upload. Nothing is sent to an authority or bank. |
| Format | Each file format is a dated entry with its official description. A format that isn't confirmed is not offered. |
| Bank and identity numbers | Only for people who may see them today, with a reason. Recorded. |
| Totals | A file is refused if its totals don't match the approved run |
| Accounting journal | Accounts chosen in the set-up. Debits and credits must be equal. |
| Annual certificate | Data for it only. The official one comes from the tax department's site. |
| Least PF charge | Worked out for the whole company and shown apart |
| Final settlement | Begins from the exit record: last month, leave, gratuity, notice, loans, recoveries. Prepared and approved by two people. |
| Two dates | Wages and gratuity have different last days, so the settlement shows two amounts and two dates |
| Gratuity | Forfeiture and breaks in service are decisions of people, with a written reason. Never worked out. |
| Bonus | Once a year for the accounting year. The percent is entered and approved. |
| Existing exit tracking | "Due" and "paid" stay, and take the dates from here when the module is on |

## Data, access, routes, screens, tests

| Topic | Content |
|---|---|
| Data | `SalaryFile` (kind, run, fingerprint, who, when; the content isn't kept), `SalarySettlement`, `SalaryBonusYear`, `SalaryAccountMap` |
| Access | `hr:salary:files` for files. Payslip: the person, and `hr:salary:view`. |
| Routes | `/hr/salary/runs/:id/files/:kind`, `/hr/salary/me/payslips`, `/hr/salary/settlements`, `/hr/salary/bonus` |
| Screens | Files on the run, settlement next to the exit, own payslips under My HR |
| Tests | Each file against an official sample, totals, spreadsheet formulas in names, settlement examples, a person who left can no longer sign in |

## Decisions: records, retention and personal data

| Topic | Decision |
|---|---|
| How long | A setting with a least period. The least period is a legal question and is empty until answered; until then nothing is deleted. |
| Legal hold | Stops deletion, as for other HR records |
| Erasing a person | Approved results stay for the legal period, sealed. After that the amounts are destroyed and the run keeps numbers only. |
| "Download my data" | Own results, declarations, proofs, loans and settlement |
| HR export | A section of its own, with the present two-person request |
| Backup, key change | The new sealed columns join the existing tool for changing keys, and its test |

## Decisions: the existing export

| Topic | Decision |
|---|---|
| Payroll months | Not changed. Locking, approval, reopening and versions work as today. The run only reads them. |
| Provider files | Generic, Keka, greytHR, Zoho and RazorpayX stay, with the same columns. Tests compare the files before and after. |
| Module off | Nothing changes for a customer: no new menu, column or permission in use |
| Module on | The provider export is still offered, for the two months side by side |
| Side by side | A page compares the run with an uploaded provider file, person by person. Every difference needs an explanation. |
| Text about the provider | The note on pay pages says that the provider works out tax and PF. It changes only for workspaces with the module on. |
| Warning about basic pay | Offers and pay records warn when basic pay is under a set percent. The law adds the excess back and doesn't require 50% basic pay. Suggested text: "Excluded parts are more than half. The part above half counts as wages for PF, ESI and gratuity." |

## Legal rules

Read on 2026-12-28. **Confirmed** means that the figure was read in the official law or gazette text. **Explained only** means an official FAQ
or letter says so, but the law text behind it was not read. **Not confirmed** means other sources only, or no source. Confirmed isn't approved: a
professional must still approve each entry. Gazette addresses have the form `egazette.gov.in/WriteReadData/<year>/<number>.pdf`.

### Wages, payment and deductions

| Rule | What it says | Official source | Confirmed? | The professional decides |
|---|---|---|---|---|
| Wages | Basic, dearness and retaining allowance count. Listed payments don't, up to half of all remuneration; the rest is added back. | Code on Social Security 2020 (No. 36 of 2020), s. 2(88), 28 Sep 2020, 2020/222111 | Confirmed | The class of each allowance, above all special allowance and incentives. The Ministry's FAQs don't agree with each other. |
| Wages for payment | Conveyance, house rent, awards and overtime count here | Same, second condition | Confirmed | Whether the limit for deductions uses this figure |
| Pay in kind | Counts up to 15% of wages | Same | Confirmed | 15% of which amount |
| Employer's PF in the comparison | Contributions are on the list of excluded payments | Same | Confirmed | Whether it counts in the 50% test |
| The test is monthly | With an example: 60,000 in all, wages 30,000 | Labour Ministry compilation of FAQs, 25 Oct 2026, and FAQ, Dec 2026, labour.gov.in | Explained only | Months with one-off payments |
| Day of payment | Before the end of the 7th day of the next month | Code on Wages 2019 (No. 29 of 2019), s. 17(1), 8 Aug 2019 | Confirmed | Shorter state rules, see States |
| Final wages | Within two working days of leaving | Same, s. 17(2) | Confirmed | Which parts belong to it |
| Limit for deductions | Not above 50% of wages | Same, s. 18(3) | Confirmed | Whether income tax and contributions count in it |
| Excess | Carried forward in instalments, never above 50% in a month | Wages (Central) Rules 2026, G.S.R. 343(E), 8 May 2026, rule 13, 2026/272365 | Confirmed | State rules |
| Interest on loans | As the Central Government instructs | Same, rule 20 | Confirmed, the instructions were not found | Highest rate |
| Bonus | 8 1/3% or 100 rupees, up to 20%, from 30 days of work | Code on Wages, s. 26 | Confirmed | Method for part years |
| Bonus limits | Reported: wages up to 21,000, calculated on 7,000 or the minimum wage | Reported notifications of 25 Aug 2026 | Not confirmed | Both figures |
| Minimum wages | Set by each state | None read | Not confirmed | Figures. The program doesn't check them. |

### PF, pension, insurance and ESI

| Rule | What it says | Official source | Confirmed? | The professional decides |
|---|---|---|---|---|
| PF rate | 12% each, 10% for notified classes, nearest rupee | EPF Scheme 2026, G.S.R. 525(E), 29 Jun 2026, para. 18, 2026/273957; corrections G.S.R. 703(E), 4 Aug 2026, 2026/275186 | Confirmed | Whether a 10% class applies |
| PF ceiling | 25,000 from 17 September 2026 | S.O. 5109(E), 17 Sep 2026, labour.gov.in | Confirmed | None |
| PF ceiling before | 15,000 | S.O. 2702(E), 29 May 2026 | Explained only, seen as a reference | Its first day |
| September 2026 | Wages and ceilings shared 16/30 and 14/30, one return | EPFO FAQ on the wage ceiling, Sep 2026 | Explained only. Its examples are tests here. | Other months, and unpaid days in such a month |
| Pension | 8.33% up to the ceiling, out of the employer's share, nearest rupee | Pension Scheme 2026, G.S.R. 527(E), 29 Jun 2026, para. 4, 2026/273951 | Confirmed | Members with a pension on higher wages |
| Pension, new members | PF members outside the scheme, with wages up to the new ceiling, join on 17 Sep 2026 | G.S.R. 847(E), 25 Sep 2026, 2026/276595 | Confirmed | Each such person |
| Government's pension share | Limited to wages of 15,000 | G.S.R. 890(E), 15 Oct 2026, 2026/277193 | Confirmed. Doesn't limit the employer's share. | That reading |
| Insurance and charges | 0.5% each. Least charge 500 a month, 75 without members. | EPFO FAQ, Sep 2026 | Explained only | Both rates and the wage they are worked out on |
| ESI rates | 0.75% and 3.25%, each up to the next rupee | Social Security (Central) Rules 2026, G.S.R. 344(E), 8 May 2026, rule 19, 2026/272366 | Confirmed | None |
| ESI ceiling | 21,000, and 25,000 for disabled people, from 21 Nov 2026 | Gazette, about 20 Nov 2026, 2026/278112. The number could not be read; reported as S.O. 6339(E). | Confirmed, except the number | Which wage is compared, and the ceiling before that day |
| ESI after a rise | Cover goes on to the end of the contribution period | Labour Ministry FAQ, Dec 2026, naming S.O. 2351(E), 8 May 2026 | Explained only | A rise inside a month |
| ESI on very low wages | Earlier law: no own share. Not found in the new central rules. | None found | Not confirmed | Whether it still exists |

### States

The first states are Telangana, Karnataka and Maharashtra (decided 2026-12-28).

| Rule | What it says | Official source | Confirmed? | The professional decides |
|---|---|---|---|---|
| Professional tax, Telangana | Up to 15,000 nothing, 15,001 to 20,000 150 a month, above 20,000 200. No other amount in February. | First Schedule "as amended up to date", Commercial Taxes Department, tgct.gov.in, page without a date | Confirmed on the department's site. The amending order was not read. | Salary between 15,000 and 15,001; what counts as salary |
| Telangana, exempt | People with a disability of 40% or more (entry 39) | Same | Confirmed on the site | Proof needed. An age limit was not found. |
| Professional tax, Karnataka | 200 a month from 25,000, 300 in February, from 1 Apr 2025 | Karnataka Act 33 of 2025, dpal.karnataka.gov.in | Confirmed | What counts as salary |
| Professional tax, Maharashtra | Men: above 7,500 175, above 10,000 200 and 300 in February. Women: from above 25,000. | Rate schedules "1/4/2023 onwards", mahagst.gov.in; change by Act 19 of 2023, 6 Apr 2023 | Confirmed. The department's list of changes, read on 2026-12-28, shows no later change of rates: 2024 was an exemption for armed police forces, February 2026 the day of payment. | None |
| Welfare fund, Telangana | 2 from the employee, 5 from the employer, a year. Establishments with 20 or more people. | Labour Welfare Fund Act 1987 (No. 34 of 1987), s. 2 and 10(1), labour.telangana.gov.in | Confirmed. The department's own page also names 7 for a worker and year. | Whether a later order changed it |
| Telangana, month | People on the register at the end of December, paid by 31 January | Labour Welfare Fund Rules 1988, rule 6 | Explained only: read in a search summary, not in the rules | That December's pay is the right one |
| Welfare fund, Karnataka, amounts | 50 and 100 a year, for people on the register on 31 December | Bill 44 of 2024 as passed by the Assembly, Dec 2024, kla.kar.nic.in; reported as Act 5 of 2025, 10 Jan 2025. The department's copy of the Act still shows 20 and 40. | Explained only: the bill, not the Act, was read. The next bill quotes 50 as the law in force. | First year it applies to |
| Welfare fund, Karnataka, who | From 10 people instead of more than 50 | Bill 68 of 2025, prsindia.org; reported in force from 7 Jan 2026 | Explained only: the bill, not the Act, was read | First day |
| Welfare fund, Maharashtra | 25 from the employee, 75 from the employer, for people on the register on 30 June and 31 December. From 5 people. | Act 25 of 2024, new s. 6BB(2), in the Welfare Board's copy of the Act, mlwb.in | Confirmed | First period; the State may raise it by notification every three years |
| Welfare fund, who is left out | Telangana and Maharashtra: managers, and supervisors above 1,600 (Telangana) or 3,500 (Maharashtra) a month. Telangana also apprentices and part-time staff. | The same Acts, definition of employee | Confirmed for these two. Not checked for Karnataka. | How a company decides who is a manager |
| Rules under the Codes, Telangana | Only a draft: discussed from 11 to 16 June 2026 | labour.telangana.gov.in, "State draft rules" | Confirmed that the department lists drafts only. No final rules were found. | Which rules apply until then |
| Rules under the Codes, Karnataka | Draft of 23 Jan 2026. Law firms disagree on whether final rules exist. | None read | Not confirmed | Same |
| Rules under the Codes, Maharashtra | Maharashtra Wage Rules 2026, in force 5 Nov 2026. Rule 11: excess deductions carried forward, never above 50% in a month. Rule 18: interest on loans as instructed. Social Security Rules reported for 1 Dec 2026. | No. COW-0126/C.R.09/Lab7, 5 Nov 2026, read in a law firm's copy of the gazette | Explained only: the copy isn't official. The Social Security Rules were not read. | Both texts |
| Day of payment, Telangana | Shops Act 1988, s. 38: before the 5th day ends, and before the 2nd working day ends when the employer terminates | labour.telangana.gov.in | Confirmed as text of the Act | Whether it still applies beside the Code on Wages (7th day). Until then the set-up suggests the 5th. |
| Day of payment, Karnataka and Maharashtra | No shorter day was found | None read | Not confirmed | State Shops Acts |
| Other states | | None read | Not confirmed | Refused until entered |

### Income tax

| Rule | What it says | Official source | Confirmed? | The professional decides |
|---|---|---|---|---|
| Law in force | From 1 April 2026 | Income-tax Act 2025 (No. 30 of 2025), 21 Aug 2025, 2025/265620 | Confirmed | None |
| Deduction from salary | At the average rate, when paid. Differences may be put right within the year. | Same, s. 392 | Confirmed | Even shares or average rate, one-off payments, March paid in April |
| New regime | Steps of 4 lakh from 0 to 30%. Applies unless the person opts out. | Same, s. 202 | Confirmed. Not changed by the Finance Act 2026. | None |
| Old regime | 2.5, 5 and 10 lakh; from age 60 3 lakh; from age 80 5 lakh free | Finance Act 2026, 30 Mar 2026, 2026/271439 | Confirmed | None |
| Standard deduction | 75,000 new, 50,000 old | Act, s. 19(1) | Confirmed | None |
| Rebate | New: up to 60,000 for income to 12 lakh, eased above. Old: 12,500 to 5 lakh. | Same, s. 156 | Confirmed | None |
| Surcharge and cess | 10, 15, 25 and 37% above 50 lakh, 1, 2 and 5 crore, at most 25% in the new regime, eased above each step. Cess 4%. | Finance Act 2026 | Confirmed | Order of easing and cess |
| Rounding | To the nearest 10 rupees | Act, s. 516 | Confirmed | Rounding each month |
| No PAN | 20% in the other cases | Same, s. 397(2) | Confirmed | How it applies to salary |
| Arrears | Relief is possible | Same, s. 157 | Confirmed | Who works it out. Not in this module. |
| House rent, claims, perquisites | In the Income-tax Rules 2026 | Not read | Not confirmed | Formulas, limits and proofs |
| Forms 130 and 138 | Listed on the tax department's site. The site refuses automatic reading. | Not read | Not confirmed | Form and content |

### Leaving

| Rule | What it says | Official source | Confirmed? | The professional decides |
|---|---|---|---|---|
| Gratuity | 15 days for each year, month / 26, more than six months count as a year, after five years | Code on Social Security, s. 53 | Confirmed | Four years and 240 days |
| Death, disablement, end of a fixed term | Five years aren't needed | Same | Confirmed | Method for death |
| Fixed term | After one year | Social Security (Central) Rules 2026, rule 33 | Confirmed. The Code says "pro rata", the rule counts more than six months as a year. | Which one applies |
| Highest gratuity | 20 lakh | Labour Ministry FAQ, Dec 2026 | Explained only. The notification was not found. | The figure |
| New wages for old years | For the whole service, for people leaving from 21 Nov 2025 | Same | Explained only | That reading |
| Payment of gratuity | Within 30 days | Same | Explained only | The day it is counted from |
| Tax on gratuity | The Act still names the repealed law of 1972 | Income-tax Act 2025, Schedule on salaries, no. 5 | Confirmed | How it applies now |
| Tax on leave encashment | The least of four amounts, 30 days a year, ten months' average | Same, no. 14 | Confirmed | Method |
| Limit for it | Reported 25 lakh | Not read | Not confirmed | The figure under the new Act |
| Least time for keeping records | | Not read | Not confirmed | For wages, PF, ESI and tax |

## Questions for the payroll professional, by state

| State | Question |
|---|---|
| Telangana | Is there an order after the published schedule that changes the slabs? Is there an exemption by age? |
| Telangana | Is the welfare fund still 2 and 5 rupees, and is it taken from December's pay, also from people who left before 31 December? |
| Telangana | Does the 5th day of the Shops Act still apply, or the 7th day of the Code? |
| Telangana, Karnataka | Which wage rules apply while the state has only a draft? |
| Karnataka | Does the enacted Act 5 of 2025 say 50 and 100, and for which year first? Does the limit of 10 people apply from 7 January 2026? |
| Maharashtra | Please confirm the Wage Rules of 5 November and the Social Security Rules of 1 December 2026 from the official gazette. |
| All | Who counts as a manager or supervisor and pays no welfare fund? |
| All | What counts as a day worked for the statutory bonus: days without a punch that were paid, holidays, days off, paid leave, days at home? The program counts days at work and on paid leave, and asks a person where paid days have no record. |
| All | Does recorded work on a weekly off or a holiday count as a day worked for the statutory bonus? The program doesn't count it by itself, and asks a person when it could make the difference. |
| All | May days from when a company had attendance switched off count as worked for everybody, by one written decision? |

The other questions are in the last column of the tables above.

## Conditions before real use

1. A chartered accountant or payroll specialist approves every rule entry and the worked examples, in writing.
2. Two months run beside the customer's provider, and every difference is explained.
3. Three states only: Telangana, Karnataka and Maharashtra. Each is switched on when its professional tax, its welfare fund and the
   rules under the Codes that apply there are approved. Every other state is refused.
4. The security review of each part is closed.
5. Somebody is named who watches for new notifications. The rules page shows the day of the last check.

## Not in this phase

Moving money, filing, tax advice, AI, contractors, other countries, more than one employer in a run, half-yearly
professional tax, pension on higher wages, piece rates, shares and options, checking minimum wages.

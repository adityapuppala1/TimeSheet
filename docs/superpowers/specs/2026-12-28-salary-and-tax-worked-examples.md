# Salary and tax (India): worked examples to check by hand

**EXAMPLE, not approved. Not checked by a payroll professional.** The people are invented. Many rates repeat what official texts said on
2026-12-28, others are only plausible. Plan and sources: `../plans/2026-12-28-salary-and-tax.md`.

Every figure in bold was worked out by hand and is compared with the program by a test, which also reads this page. For each example the
professional answers: is the method right, is the rounding right, and which rule says so?

## Rates used here

| Rule | Example value |
|---|---|
| Wages | Excluded payments count up to 50% of all remuneration, the rest is added back |
| PF | 12% own, 12% employer, of which 8.33% pension. Insurance 0.5%, charges 0.5%. Nearest rupee |
| PF ceiling | 15,000 until 16 September 2026, 25,000 from 17 September 2026 |
| ESI | 0.75% own, 3.25% employer, up to the next rupee. Ceiling 21,000 |
| Professional tax, Karnataka | 200 a month from 25,000, 300 in February |
| Professional tax, Telangana | Nothing up to 15,000, 150 a month up to 20,000, 200 above. No other amount in February |
| Welfare fund, Telangana | In December: 2 own, 5 employer |
| Income tax, new | Free up to 4 lakh, then 5, 10, 15, 20, 25 and 30% in steps of 4 lakh. Standard deduction 75,000. Rebate up to 12 lakh |
| Income tax, old | Free up to 2.5 lakh, 5% to 5 lakh, 20% to 10 lakh, then 30%. Standard deduction 50,000 |
| Surcharge and cess | 10% above 50 lakh. Cess 4%. Tax to the nearest 10 rupees |
| Limit for deductions | 50% of wages |
| Pay by days | Calendar days, to the paisa |

The person of examples 1, 2, 10, 11 and 13 earns basic pay 30,000, HRA 15,000 and special allowance 5,000, is a member of PF and pension
scheme, works in Karnataka, and earned 3,00,000 from April to September 2026. The special allowance counts as wages here.

## Example 1: an ordinary month, October 2026

| Figure | By hand | Rupees |
|---|---|---|
| Gross | 30,000 + 15,000 + 5,000 | **50,000.00** |
| Wages for PF and ESI | Basic 30,000 + special 5,000. HRA 15,000 is below half of 50,000, nothing is added back | **35,000.00** |
| Own PF | 12% of 25,000 | **3,000.00** |
| Employer PF | 3,000 - 2,083 | **917.00** |
| Pension | 8.33% of 25,000 = 2,082.50 | **2,083.00** |
| Insurance | 0.5% of 25,000 | **125.00** |
| Admin charges | 0.5% of 25,000 | **125.00** |
| Professional tax | Salary is 25,000 or more | **200.00** |
| Income tax | 12 x 50,000 - 75,000 = 5,25,000. Tax 6,250, rebate 6,250 | **0.00** |
| Net pay | 50,000 - 3,000 - 200 | **46,800.00** |

## Example 2: two and a half days without pay, October 2026

Paid days: 31 - 2.5 = 28.5.

| Figure | By hand | Rupees |
|---|---|---|
| Basic | 30,000 x 28.5 / 31 | **27,580.65** |
| HRA | 15,000 x 28.5 / 31 | **13,790.32** |
| Special | 5,000 x 28.5 / 31 | **4,596.77** |
| Gross | The three together | **45,967.74** |
| Wages for PF and ESI | 27,580.65 + 4,596.77. Still above 25,000, so PF stays 3,000 | **32,177.42** |
| Net pay | 45,967.74 - 3,000 - 200 | **42,767.74** |

## Example 3: excluded payments above half

Basic pay 20,000, HRA 25,000, conveyance 15,000. The Labour Ministry explains the rule with the same totals (FAQ of 25 October 2026, question 9).

| Figure | By hand | Rupees |
|---|---|---|
| Gross | 20,000 + 25,000 + 15,000 | **60,000.00** |
| Wages for PF and ESI | Excluded 40,000, half is 30,000, so 10,000 is added to 20,000 | **30,000.00** |

## Example 4: two PF ceilings in one month, September 2026

Basic pay 20,000 only. EPFO shows the same case (FAQ on the wage ceiling, question 7, scenario C) without rounding: 2,080.00, 636.13,
1,443.87, 86.67 and 86.67.

PF wages: 15,000 x 16/30 = 8,000.00 and 20,000 x 14/30 = 9,333.33, together 17,333.33.

| Figure | By hand | Rupees |
|---|---|---|
| Own PF | 12% of 17,333.33 | **2,080.00** |
| Employer PF | 2,080 - 1,444 | **636.00** |
| Pension | 8.33% of 17,333.33 = 1,443.87 | **1,444.00** |
| Insurance | 0.5% of 17,333.33 = 86.67 | **87.00** |
| Admin charges | 0.5% of 17,333.33 = 86.67 | **87.00** |

## Example 5: ESI goes up to the next rupee

Basic pay 12,345, HRA 6,000.

| Figure | By hand | Rupees |
|---|---|---|
| Wages for PF and ESI | HRA is below half of 18,345 | **12,345.00** |
| Own ESI | 0.75% of 12,345 = 92.59 | **93.00** |
| Employer ESI | 3.25% of 12,345 = 401.21 | **402.00** |

## Example 6: income tax, new regime, April 2026

Basic pay 1,00,000, HRA 50,000, special allowance 50,000. The PF ceiling is still 15,000.

| Figure | By hand | Rupees |
|---|---|---|
| Income of the year | 12 x 2,00,000 - 75,000 | **23,25,000.00** |
| Tax for the year | 20,000 + 40,000 + 60,000 + 80,000 + 25% of 3,25,000 = 2,81,250, and 4% cess 11,250 | **2,92,500.00** |
| Income tax | 2,92,500 / 12 | **24,375.00** |
| Own PF | 12% of 15,000 | **1,800.00** |
| Net pay | 2,00,000 - 1,800 - 200 - 24,375 | **1,73,625.00** |

## Example 7: just above the rebate, new regime

Salary of the year 12,85,000. The tax before cess may not be more than the income above 12 lakh.

| Figure | By hand | Rupees |
|---|---|---|
| Income | 12,85,000 - 75,000 | **12,10,000.00** |
| Tax by slabs | 20,000 + 40,000 + 15% of 10,000 | **61,500.00** |
| Rebate | 61,500 - 10,000 | **51,500.00** |
| Surcharge | Below 50 lakh | **0.00** |
| Cess | 4% of 10,000 | **400.00** |
| Tax for the year | 10,000 + 400 | **10,400.00** |

## Example 8: just above 50 lakh, new regime

Salary of the year 50,85,000. The surcharge may not cost more than the income above 50 lakh.

| Figure | By hand | Rupees |
|---|---|---|
| Income | 50,85,000 - 75,000 | **50,10,000.00** |
| Tax by slabs | 3,00,000 + 30% of 26,10,000 | **10,83,000.00** |
| Rebate | Above the limit | **0.00** |
| Surcharge | 10% would be 1,08,300. Tax at 50 lakh is 10,80,000, plus 10,000, less 10,83,000 | **7,000.00** |
| Cess | 4% of 10,90,000 | **43,600.00** |
| Tax for the year | 10,90,000 + 43,600 | **11,33,600.00** |

## Example 9: old regime

Salary of the year 12,00,000, professional tax 2,500, savings of 1,80,000 claimed with a limit of 1,50,000.

| Figure | By hand | Rupees |
|---|---|---|
| Income | 12,00,000 - 50,000 - 2,500 - 1,50,000 | **9,97,500.00** |
| Tax by slabs | 12,500 + 20% of 4,97,500 | **1,12,000.00** |
| Rebate | Above 5 lakh | **0.00** |
| Surcharge | Below 50 lakh | **0.00** |
| Cess | 4% of 1,12,000 | **4,480.00** |
| Tax for the year | 1,12,000 + 4,480 | **1,16,480.00** |

## Example 10: a late pay rise

Basic pay rose from 20,000 to 24,000 on 17 August 2026 and was approved in October. August is worked out again with August's rules.
The difference is paid with October, whose own pay is the one of example 1. (The two months have different pay only to keep the sums short.)

| Figure | By hand | Rupees |
|---|---|---|
| Arrears in October | 20,000 x 16/31 + 24,000 x 15/31 = 21,935.48, less 20,000 paid | **1,935.48** |
| Own ESI for August | 0.75% of 21,935.48 = 164.52, so 165, less 150 | **15.00** |
| Employer ESI for August | 3.25% of 21,935.48 = 712.90, so 713, less 650 | **63.00** |
| Gross | 50,000 + 1,935.48 | **51,935.48** |
| Net pay | 51,935.48 - 3,000 - 200 - 15. PF for August stays on 15,000 | **48,720.48** |

## Example 11: an advance and a loan that do not fit

The person of example 1 owes an advance of 30,000 and has a loan of 1,00,000 at 12% a year, 10,000 a month.

| Figure | By hand | Rupees |
|---|---|---|
| Room for recoveries | Half of 50,000 is 25,000, less 3,200 required by law | **21,800.00** |
| Advance taken | As much as fits | **21,800.00** |
| Advance carried forward | 30,000 - 21,800 | **8,200.00** |
| Loan paid | No room left | **0.00** |
| Loan outstanding | 1,00,000 and one month's interest of 1,000 | **1,01,000.00** |
| Net pay | 50,000 - 3,200 - 21,800 | **25,000.00** |

## Example 12: statutory bonus

Wages 18,000 a month for a year, in one month only half of it earned. Minimum wage 12,000, limit for the calculation 7,000, so 12,000
counts. The bonus is eight and one-third percent.

| Figure | By hand | Rupees |
|---|---|---|
| Bonus | (11 x 12,000 + 6,000) / 12 = 1,38,000 / 12 | **11,500.00** |

## Example 13: final settlement

The person of example 1 joined on 1 April 2019, resigned, and leaves on 15 October 2026 with 10 days of leave and a loan of 20,000
without interest.

| Figure | By hand | Rupees |
|---|---|---|
| Pay for the last month | 14,516.13 + 7,258.06 + 2,419.35, each x 15/31 | **24,193.54** |
| Leave encashment | 35,000 / 30 x 10 | **11,666.67** |
| Gratuity | 7 years, 6 months, 15 days count as 8 years: 35,000 / 26 x 15 x 8 = 1,61,538.46 | **1,61,538.00** |
| Own PF | 12% of 16,935.48 = 2,032.26 | **2,032.00** |
| Loan paid | Half of 24,193.54 is 12,096.77, less 2,032 | **10,064.77** |
| Loan outstanding | 20,000 - 10,064.77 | **9,935.23** |
| Net pay | 24,193.54 + 11,666.67 + 1,61,538 - 2,032 - 10,064.77 | **1,85,301.44** |
| Due with the wages | 1,85,301.44 - 1,61,538 | **23,763.44** |

## Example 14: Telangana in December

Basic pay 12,000 and HRA 8,000 in December 2026, with the same pay in the eight months before.

| Figure | By hand | Rupees |
|---|---|---|
| Gross | 12,000 + 8,000 | **20,000.00** |
| Wages for PF and ESI | HRA is below half of 20,000 | **12,000.00** |
| Own PF | 12% of 12,000 | **1,440.00** |
| Own ESI | 0.75% of 12,000 | **90.00** |
| Employer ESI | 3.25% of 12,000 | **390.00** |
| Professional tax | 20,000 is the last amount of the step of 150 | **150.00** |
| Own welfare fund | Fixed, in December | **2.00** |
| Employer welfare fund | Fixed, in December | **5.00** |
| Net pay | 20,000 - 1,440 - 90 - 150 - 2. The year's income is far below the rebate limit, so there is no income tax | **18,318.00** |

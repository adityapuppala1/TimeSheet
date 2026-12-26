import type { HrPayCurrency } from "@timesheet/shared";

/** Pay on screen: "₹24,00,000". Letters and their preview use the shared formatHrPay, because the PDF fonts have no rupee sign. */
export const payText = (value: number, code: HrPayCurrency): string =>
  new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", { style: "currency", currency: code, maximumFractionDigits: 0 }).format(value);

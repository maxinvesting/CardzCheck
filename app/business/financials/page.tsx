import { redirect } from "next/navigation";

/** Financials became the Accounting (CFO) desk — keep old links working. */
export default function FinancialsRedirect() {
  redirect("/business/accounting");
}

// Types and formatting shared by the CRM page (/admin/crm) and the full-page
// contact view it opens (client/src/components/contact-page.tsx).

import { Activity, CalendarClock, CheckCircle2, FileText, Mail, MessageSquare, Phone } from "lucide-react";

export interface CrmContact {
  fubId: string;
  origin?: "app" | "fub";
  tags?: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  stage: string | null;
  source: string | null;
  assignedTo: string | null;
  fubCreatedAt: string | null;
  lastActivityAt: string | null;
  // On the detail view: imported fields that have been edited in the app.
  editedFields?: string[];
}

export interface CrmActivity {
  id: number;
  uid?: string;
  kind: string;
  contactFubId: string | null;
  title: string | null;
  body: string | null;
  direction: string | null;
  outcome: string | null;
  durationSeconds: number | null;
  occurredAt: string | null;
  dueAt: string | null;
  completed: boolean;
}

export interface CrmDeal {
  fubId: string;
  name: string | null;
  value: number | null;
  // The counts in the overview are computed on stageFubId, so the cards match
  // on it too. Matching on stageName instead put a deal in every column whose
  // stage happened to share a name, and showed none at all when a deal had an
  // id but no mapped name.
  stageFubId: string | null;
  stageName: string | null;
  status: string | null;
  contactFubId: string | null;
}

export function money(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "$0";
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n).toLocaleString("en-CA")}`;
}

export function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-CA", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

export function duration(seconds: number | null): string | null {
  if (!seconds || seconds <= 0) return null;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export const KIND_ICON: Record<string, typeof Phone> = {
  call: Phone,
  text: MessageSquare,
  event: Activity,
  note: FileText,
  email: Mail,
  task: CheckCircle2,
  appointment: CalendarClock,
};

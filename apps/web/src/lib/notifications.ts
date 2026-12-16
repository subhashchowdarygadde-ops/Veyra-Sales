/** Types for notifications and automation rules (API: /notifications, /automation/rules, ADR-0012). */
export interface AppNotification {
  id: string;
  rule_key: string;
  title: string;
  body: string;
  link_path: string | null;
  created_at: string;
  read_at: string | null;
}

export interface AutomationRule {
  key: string;
  title: string;
  description: string;
  kind: "event" | "scheduled";
  recipients: string;
  enabled: boolean;
  email: boolean;
  days: number | null;
  days_label: string | null;
}

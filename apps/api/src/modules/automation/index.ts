/** Public API of the automation module: notifications and built-in workflow rules (Phase 6c, ADR-0012). */
export { AutomationService, type RunResult } from "./application/automation-service.js";
export { NotificationService } from "./application/notification-service.js";
export { RULES, RULE_KEYS, EVENT_RULES, type RuleKey } from "./domain/rules.js";
export { automationRoutes } from "./presentation/routes.js";

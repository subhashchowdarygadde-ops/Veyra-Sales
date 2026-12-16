/** Public API of the customer portal module (ADR-0009). */
export {
  PortalAuthService,
  INVITE_LINK_DAYS,
  SIGN_IN_LINK_MINUTES,
  PORTAL_SESSION_HOURS,
  PORTAL_IDLE_MINUTES,
  type PortalPrincipal,
} from "./application/portal-auth-service.js";
export { PortalService } from "./application/portal-service.js";
export {
  portalRoutes,
  portalAccessRoutes,
  PORTAL_COOKIE,
  PORTAL_CSRF_COOKIE,
} from "./presentation/routes.js";

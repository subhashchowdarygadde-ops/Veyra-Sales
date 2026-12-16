/** Public API of the identity module. Other modules import only from here. */
export type { AuthProvider } from "./application/auth-provider.js";
export { IdentityService } from "./application/identity-service.js";
export { PasswordService } from "./application/password-service.js";
export { LocalAuthProvider } from "./infrastructure/local-auth-provider.js";
export { identityRoutes } from "./presentation/routes.js";

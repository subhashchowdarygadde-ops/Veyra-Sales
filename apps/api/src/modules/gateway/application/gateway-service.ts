import type { Clock } from "../../../shared/clock.js";
import { actorUserId, type RequestContext } from "../../../shared/context.js";
import { writeAudit } from "../../../shared/audit.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { newId, newToken } from "../../../shared/ids.js";
import { secretHint, type SecretBox } from "../../../shared/secrets.js";
import { loadGrants } from "../../organization/index.js";
import { GatewayError, type Provider } from "../domain/adapter.js";
import {
  PROVIDER_LABEL,
  adapterFor,
  credentialsOf,
  loadGateway,
  notConfigured,
  type Adapters,
  type GatewayRow,
} from "./gateway-common.js";

export interface ConnectInput {
  provider: Provider;
  secret_key: string;
  public_key?: string | null;
  webhook_secret?: string | null;
}

export interface UpdateGatewayInput {
  webhook_secret?: string | null;
  public_key?: string | null;
  status?: "active" | "disabled";
}

/** Turn a gateway call failure into a field error the settings screen can show. */
export function gatewayFieldError(err: unknown, field: string): never {
  if (err instanceof GatewayError)
    throw validation(err.message, [
      { field, code: err.gatewayCode ?? "gateway_error", message: err.message },
    ]);
  throw err;
}

/**
 * Connected payment gateways (one per provider per organization). The organization's own account:
 * it pastes a secret or restricted key and the webhook signing secret; both are verified against
 * the gateway and stored encrypted. Keys are never returned, only a hint such as "sk_test_…4242".
 */
export class GatewayService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly box: SecretBox | null,
    private readonly adapters: Adapters,
    private readonly apiPublicUrl: string,
  ) {}

  private view(g: GatewayRow) {
    return {
      id: g.id,
      provider: g.provider,
      provider_label: PROVIDER_LABEL[g.provider],
      mode: g.mode,
      status: g.status,
      public_key: g.public_key,
      secret_key_hint: g.secret_key_hint,
      has_webhook_secret: g.webhook_secret_enc !== null,
      webhook_url: `${this.apiPublicUrl}/api/v1/webhooks/${g.provider}/${g.webhook_path_token}`,
      account_id: g.account_id,
      verified_at: g.verified_at,
      ready: g.status === "active" && g.webhook_secret_enc !== null,
      created_at: g.created_at,
      updated_at: g.updated_at,
    };
  }

  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      if (!grants.has("billing_settings:manage")) grants.require("payment:read");
      const { rows } = await tx.query<GatewayRow>("SELECT * FROM payment_gateways ORDER BY created_at");
      return {
        configured: this.box !== null,
        available_providers: (Object.keys(this.adapters) as Provider[]).map((p) => ({
          provider: p,
          label: PROVIDER_LABEL[p],
        })),
        gateways: rows.map((g) => this.view(g)),
      };
    });
  }

  async connect(ctx: RequestContext, input: ConnectInput) {
    if (!this.box) throw notConfigured();
    const box = this.box;
    const adapter = adapterFor(this.adapters, input.provider);
    // Verify the keys before anything is stored.
    const creds = { secretKey: input.secret_key, publicKey: input.public_key ?? null };
    const account = await adapter
      .verifyCredentials(creds)
      .catch((err) =>
        gatewayFieldError(
          err,
          err instanceof GatewayError && err.gatewayCode === "invalid_key_id" ? "public_key" : "secret_key",
        ),
      );
    const mode = adapter.isLive(creds) ? "live" : "test";
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("billing_settings:manage");
      const now = this.clock.now();
      const { rows: existing } = await tx.query<GatewayRow>(
        "SELECT * FROM payment_gateways WHERE provider = $1 FOR UPDATE",
        [input.provider],
      );
      const secretEnc = box.seal(input.secret_key, ctx.orgId);
      const webhookEnc = input.webhook_secret ? box.seal(input.webhook_secret, ctx.orgId) : null;
      let id: string;
      if (existing[0]) {
        id = existing[0].id;
        await tx.query(
          `UPDATE payment_gateways SET mode = $2, status = 'active', public_key = $3, secret_key_enc = $4,
             webhook_secret_enc = coalesce($5, webhook_secret_enc), secret_key_hint = $6, account_id = $7,
             verified_at = $8, updated_by = $9 WHERE id = $1`,
          [
            id,
            mode,
            input.public_key ?? null,
            secretEnc,
            webhookEnc,
            secretHint(input.secret_key),
            account.accountId,
            now,
            actorUserId(ctx),
          ],
        );
      } else {
        id = newId();
        await tx.query(
          `INSERT INTO payment_gateways (id, organization_id, provider, mode, public_key, secret_key_enc, webhook_secret_enc,
             secret_key_hint, webhook_path_token, account_id, verified_at, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)`,
          [
            id,
            ctx.orgId,
            input.provider,
            mode,
            input.public_key ?? null,
            secretEnc,
            webhookEnc,
            secretHint(input.secret_key),
            newToken(),
            account.accountId,
            now,
            actorUserId(ctx),
          ],
        );
      }
      await writeAudit(tx, ctx, {
        action: existing[0] ? "payment_gateway.keys_replaced" : "payment_gateway.connected",
        entityType: "payment_gateway",
        entityId: id,
        changes: {
          provider: input.provider,
          mode,
          account_id: account.accountId,
          secret_key: "[redacted]",
          webhook_secret: input.webhook_secret ? "[redacted]" : null,
        },
      });
      return this.view(await loadGateway(tx, id));
    });
  }

  async update(ctx: RequestContext, id: string, input: UpdateGatewayInput) {
    if (!this.box) throw notConfigured();
    const box = this.box;
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("billing_settings:manage");
      const g = await loadGateway(tx, id);
      const sets: string[] = [];
      const params: unknown[] = [id];
      const changes: Record<string, unknown> = {};
      if (input.webhook_secret !== undefined) {
        params.push(input.webhook_secret ? box.seal(input.webhook_secret, ctx.orgId) : null);
        sets.push(`webhook_secret_enc = $${params.length}`);
        changes.webhook_secret = input.webhook_secret ? "[redacted]" : null;
      }
      if (input.public_key !== undefined) {
        // A Razorpay key id is half of the credential: changing it means connecting again.
        if (g.provider === "razorpay" && input.public_key !== g.public_key)
          throw validation("Connect Razorpay again to change the key id", [
            {
              field: "public_key",
              code: "reconnect_required",
              message: "Connect again with the new key id and secret",
            },
          ]);
        params.push(input.public_key);
        sets.push(`public_key = $${params.length}`);
        changes.public_key = { from: g.public_key, to: input.public_key };
      }
      if (input.status !== undefined && input.status !== g.status) {
        params.push(input.status);
        sets.push(`status = $${params.length}`);
        changes.status = { from: g.status, to: input.status };
      }
      if (!sets.length) return this.view(g);
      params.push(actorUserId(ctx));
      sets.push(`updated_by = $${params.length}`);
      await tx.query(`UPDATE payment_gateways SET ${sets.join(", ")} WHERE id = $1`, params);
      await writeAudit(tx, ctx, {
        action: input.status === "disabled" ? "payment_gateway.disabled" : "payment_gateway.updated",
        entityType: "payment_gateway",
        entityId: id,
        changes,
      });
      return this.view(await loadGateway(tx, id));
    });
  }

  /** Check the stored keys against the gateway again. */
  async test(ctx: RequestContext, id: string) {
    const g = await withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("billing_settings:manage");
      return loadGateway(tx, id);
    });
    const adapter = adapterFor(this.adapters, g.provider);
    const account = await adapter
      .verifyCredentials(credentialsOf(this.box, g))
      .catch((err) => gatewayFieldError(err, "secret_key"));
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await tx.query("UPDATE payment_gateways SET verified_at = $2, account_id = $3 WHERE id = $1", [
        id,
        this.clock.now(),
        account.accountId,
      ]);
      await writeAudit(tx, ctx, {
        action: "payment_gateway.verified",
        entityType: "payment_gateway",
        entityId: id,
        changes: { account_id: account.accountId },
      });
      return this.view(await loadGateway(tx, id));
    });
  }
}

/**
 * The organization's gateway for an invoice in this currency, ready for checkout, if any. With
 * both connected, Razorpay takes INR (UPI, netbanking and Indian cards) and Stripe the rest.
 */
export async function readyGatewayFor(
  tx: Tx,
  adapters: Adapters,
  currency: string,
): Promise<GatewayRow | null> {
  const { rows } = await tx.query<GatewayRow>(
    "SELECT * FROM payment_gateways WHERE status = 'active' AND webhook_secret_enc IS NOT NULL",
  );
  const rank = (g: GatewayRow) => (g.provider === (currency === "INR" ? "razorpay" : "stripe") ? 0 : 1);
  return (
    rows.sort((a, b) => rank(a) - rank(b)).find((g) => adapters[g.provider]?.supportsCurrency(currency)) ??
    null
  );
}

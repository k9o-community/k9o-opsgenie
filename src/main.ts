/**
 * k9o-opsgenie — core connector logic.
 *
 * Install is not handled here. No extension holds a
 * vendor credential at install, at rest or at use. The Opsgenie API key is
 * bound by the platform and attached to outbound calls inside the platform
 * boundary; that authenticated-send verb is not extension-callable yet, so
 * install refuses and the outbound operations (src/outbound.ts) refuse for
 * the same reason.
 *
 * Inbound: Opsgenie outgoing-webhook payload normaliser. Opsgenie webhooks
 * deliver one event per POST (no envelope wrapping like PD v3). The gateway
 * verifies webhooks at runtime; this module holds no webhook secret.
 */

import { ExtensionError, OpsgenieErrorCode } from "./error.ts";
import type { AlertPriority } from "./outbound.ts";

/** Why every credential-handling entry point refuses. */
export const RETIRED_MESSAGE =
  "Opsgenie install is retired until the platform's credential service is available. An extension may not hold a vendor API key, so the key is bound and attached by the platform, which does not offer authenticated send to extensions yet (ruling 2026-10-10).";

// Outbound operations (behind the authenticated-send seam; refuse by default).
export {
  createAlert,
  acknowledgeAlert,
  closeAlert,
  snoozeAlert,
  getAlert,
  updateAlert,
  queryOnCall,
  listTeams,
  listIntegrations,
  refusingSender,
  OPSGENIE_API_ROLE,
  type AlertPriority,
  type CreateAlertOptions,
  type AlertActionOptions,
  type AlertActionResult,
  type AlertStatus,
  type SnoozeAlertPayload,
  type UpdateAlertPayload,
  type OnCallResult,
  type TeamSummary,
  type IntegrationSummary,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "./outbound.ts";

export type OpsgenieWebhookEvent = {
  alertId: string;
  alias: string;
  action: string;
  message: string;
  description: string;
  priority: AlertPriority;
  source: string;
  status: string;
  tags: string[];
  createdAtMs: number;
  updatedAtMs: number;
};

/** Retired: refuses. See RETIRED_MESSAGE. */
export async function install(..._args: unknown[]): Promise<never> {
  throw new ExtensionError(OpsgenieErrorCode.CREDENTIAL_BROKER_UNAVAILABLE, RETIRED_MESSAGE);
}

/** Retired: nothing is held, so there is nothing to clear. */
export function uninstall(): void {}

// ---------------------------------------------------------------------------
// Inbound: receiveAlertWebhook
// ---------------------------------------------------------------------------

/**
 * receiveAlertWebhook — normalise Opsgenie outgoing-webhook payload.
 *
 * Payload shape: { alert: { ... }, action: "Create"|"Acknowledge"|"Close"|..., ... }
 */
export function receiveAlertWebhook(rawPayload: Record<string, unknown>): OpsgenieWebhookEvent {
  const alert = (rawPayload["alert"] as Record<string, unknown> | undefined) ?? rawPayload;
  return {
    alertId: String(alert["alertId"] ?? alert["id"] ?? ""),
    alias: String(alert["alias"] ?? ""),
    action: String(rawPayload["action"] ?? ""),
    message: String(alert["message"] ?? ""),
    description: String(alert["description"] ?? ""),
    priority: (alert["priority"] as AlertPriority) ?? "P3",
    source: String(alert["source"] ?? ""),
    status: String(alert["status"] ?? ""),
    tags: Array.isArray(alert["tags"]) ? (alert["tags"] as string[]) : [],
    createdAtMs: Number(alert["createdAt"] ?? 0),
    updatedAtMs: Number(alert["updatedAt"] ?? alert["createdAt"] ?? 0),
  };
}

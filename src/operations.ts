/**
 * The sandbox function operations: one entry per function the manifest declares, each dispatching its payload to the
 * matching outbound operation with the sender it is given. Kept apart from background.ts so tests can import it without
 * starting the invoke server.
 */
import {
  acknowledgeAlert,
  closeAlert,
  createAlert,
  getAlert,
  listIntegrations,
  listTeams,
  queryOnCall,
  snoozeAlert,
  updateAlert,
  type AlertActionOptions,
  type AuthenticatedSender,
  type CreateAlertOptions,
  type SnoozeAlertPayload,
  type UpdateAlertPayload,
} from "./outbound.ts";

import { regionOf, type OpsgenieRegion } from "./route-sender.ts";

type Payload = Record<string, unknown>;
type Identified = AlertActionOptions & { identifier: string };

/**
 * Splits the install's `region` off a function payload so it selects the host and is never sent to Opsgenie (an alert body is
 * the payload's own fields). "us" by default, or "eu".
 */
export function splitRegion(payload: unknown): { region: OpsgenieRegion; payload: Payload } {
  const { region, ...rest } = ((payload ?? {}) as Payload);
  return { region: regionOf(region), payload: rest };
}

export const operations = {
  create_alert: (p: Payload, s: AuthenticatedSender) => createAlert(p as unknown as CreateAlertOptions, s),
  acknowledge_alert: (p: Payload, s: AuthenticatedSender) => {
    const { identifier, ...options } = p as unknown as Identified;
    return acknowledgeAlert(identifier, options, s);
  },
  close_alert: (p: Payload, s: AuthenticatedSender) => {
    const { identifier, ...options } = p as unknown as Identified;
    return closeAlert(identifier, options, s);
  },
  snooze_alert: (p: Payload, s: AuthenticatedSender) => snoozeAlert(p as unknown as SnoozeAlertPayload, s),
  get_alert: (p: Payload, s: AuthenticatedSender) => {
    const { alertId, identifierType } = p as { alertId: string; identifierType?: "id" | "alias" };
    return getAlert(alertId, { identifierType }, s);
  },
  update_alert: (p: Payload, s: AuthenticatedSender) => updateAlert(p as unknown as UpdateAlertPayload, s),
  query_on_call: (p: Payload, s: AuthenticatedSender) => queryOnCall((p as { scheduleId: string }).scheduleId, s),
  list_teams: (_p: Payload, s: AuthenticatedSender) => listTeams(s),
  list_integrations: (_p: Payload, s: AuthenticatedSender) => listIntegrations(s),
};

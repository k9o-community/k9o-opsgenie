/**
 * k9o-opsgenie — outbound Opsgenie Alerts API operations behind the
 * credential seam.
 *
 * No code in this file reads, stores, decrypts or forwards a vendor
 * credential. Every request is handed to an injected `AuthenticatedSender`
 * which mirrors the platform's `authenticated_send(role, request)`: the
 * extension builds the canonical request (method, path-relative url,
 * non-secret headers, body); the platform sets the GenieKey credential header
 * inside its own boundary and returns only the downstream response. The key
 * is never a parameter, a header, a query value or a body field here. The
 * route sender (src/route-sender.ts) adds the region's host (US or EU) to the
 * path.
 *
 * With no sender supplied the default (`refusingSender`) refuses every call
 * with OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE and makes no request.
 *
 * Operations:
 *   createAlert       POST   /v2/alerts
 *   acknowledgeAlert  POST   /v2/alerts/{identifier}/acknowledge?identifierType=
 *   closeAlert        POST   /v2/alerts/{identifier}/close?identifierType=
 *   snoozeAlert       POST   /v2/alerts/{identifier}/snooze?identifierType=
 *   getAlert          GET    /v2/alerts/{identifier}?identifierType=
 *   updateAlert       PATCH  /v2/alerts/{identifier}?identifierType=
 *   queryOnCall       GET    /v2/schedules/{scheduleId}/on-calls
 *   listTeams         GET    /v2/teams
 *   listIntegrations  GET    /v2/integrations
 */

import { ExtensionError, OpsgenieErrorCode } from "./error.ts";

// ---------------------------------------------------------------------------
// Seam
// ---------------------------------------------------------------------------

/** Credential role name the install descriptor binds for Opsgenie API calls. */
export const OPSGENIE_API_ROLE = "opsgenie-api";

export type SenderRequest = {
  method: string;
  /** Path-relative request target including query (e.g. `/v2/alerts`). No host, no key. */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** The default when no sender is supplied: refuses, makes no request. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new ExtensionError(
      OpsgenieErrorCode.CREDENTIAL_BROKER_UNAVAILABLE,
      "No authenticated sender was supplied. No request was made.",
    );
  },
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AlertPriority = "P1" | "P2" | "P3" | "P4" | "P5";

export type CreateAlertOptions = {
  message: string;
  alias?: string;
  description?: string;
  responders?: { name?: string; id?: string; type: "team" | "user" | "escalation" | "schedule" }[];
  visibleTo?: { name?: string; id?: string; type: "team" | "user" }[];
  actions?: string[];
  tags?: string[];
  details?: Record<string, string>;
  entity?: string;
  source?: string;
  priority?: AlertPriority;
  note?: string;
};

export type AlertActionResult = {
  result: string;
  took: number;
  requestId: string;
};

export type AlertActionOptions = {
  identifierType?: "id" | "alias";
  user?: string;
  note?: string;
};

/** Opsgenie alert as returned by GET /v2/alerts/{identifier} (`data`). */
export type AlertStatus = {
  id: string;
  tinyId: string;
  alias?: string;
  message: string;
  status: string;
  priority: string;
  createdAt: string;
  updatedAt: string;
};

export type SnoozeAlertPayload = {
  /** Alert identifier; interpreted per `identifierType` (default "id"). */
  alertId: string;
  /** ISO-8601 time the snooze ends. */
  endTime: string;
  note?: string;
  identifierType?: "id" | "alias";
};

export type UpdateAlertPayload = {
  /** Alert identifier; interpreted per `identifierType` (default "id"). */
  alertId: string;
  priority?: AlertPriority;
  message?: string;
  description?: string;
  details?: Record<string, string>;
  identifierType?: "id" | "alias";
};

export type OnCallResult = {
  scheduleId: string;
  participants: readonly { id: string; name: string; type: string }[];
};

export type TeamSummary = { id: string; name: string };
export type IntegrationSummary = { id: string; name: string; type: string };

// ---------------------------------------------------------------------------
// Request helper with centralised error mapping
// ---------------------------------------------------------------------------

async function opsgenieRequest(
  sender: AuthenticatedSender,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await sender.send(OPSGENIE_API_ROLE, {
    method,
    url: path,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  // 202 Accepted is the normal asynchronous success.
  if (res.status < 200 || res.status >= 300) {
    throw new ExtensionError(
      OpsgenieErrorCode.INTERNAL_ERROR,
      `Opsgenie API error ${res.status}: ${res.body || "(unreadable)"}`,
      { status: res.status },
    );
  }

  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new ExtensionError(
      OpsgenieErrorCode.INTERNAL_ERROR,
      `Opsgenie returned a non-JSON response (${res.status}).`,
      { status: res.status },
    );
  }
}

async function opsgeniePost(
  sender: AuthenticatedSender,
  path: string,
  body: unknown,
): Promise<AlertActionResult> {
  return (await opsgenieRequest(sender, "POST", path, body)) as AlertActionResult;
}

function malformed(op: string): ExtensionError {
  return new ExtensionError(
    OpsgenieErrorCode.INTERNAL_ERROR,
    `Opsgenie returned an unexpected response shape for ${op}.`,
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Alert path with the identifierType query convention shared by every
 * alert-addressed operation. `defaultType` differs only for the legacy
 * acknowledge/close operations ("alias").
 */
function alertPath(
  op: string,
  identifier: string,
  suffix: string,
  identifierType: "id" | "alias" | undefined,
  defaultType: "id" | "alias",
): string {
  if (!identifier) {
    throw new ExtensionError(OpsgenieErrorCode.INTERNAL_ERROR, `${op} requires identifier.`);
  }
  const idType = identifierType ?? defaultType;
  return `/v2/alerts/${encodeURIComponent(identifier)}${suffix}?identifierType=${idType}`;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/**
 * createAlert — POST /v2/alerts.
 *
 * Opsgenie returns 202 Accepted with a requestId; the alert is processed
 * asynchronously.
 */
export async function createAlert(
  opts: CreateAlertOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<AlertActionResult> {
  if (!opts.message || opts.message.trim() === "") {
    throw new ExtensionError(OpsgenieErrorCode.VALIDATION_ERROR, "createAlert requires a non-empty message.");
  }
  if (opts.message.length > 130) {
    throw new ExtensionError(
      OpsgenieErrorCode.INTERNAL_ERROR,
      "Opsgenie alert message exceeds 130-character limit.",
    );
  }
  return opsgeniePost(sender, "/v2/alerts", opts);
}

async function alertAction(
  verb: "acknowledge" | "close",
  identifier: string,
  options: AlertActionOptions,
  sender: AuthenticatedSender,
): Promise<AlertActionResult> {
  const path = alertPath(
    verb === "acknowledge" ? "acknowledgeAlert" : "closeAlert",
    identifier,
    `/${verb}`,
    options.identifierType,
    "alias",
  );
  return opsgeniePost(
    sender,
    path,
    {
      ...(options.user ? { user: options.user } : {}),
      ...(options.note ? { note: options.note } : {}),
    },
  );
}

/**
 * acknowledgeAlert — POST /v2/alerts/{identifier}/acknowledge?identifierType=alias.
 *
 * `identifier` is the alert alias (preferred — operator-supplied stable key) or
 * the Opsgenie-assigned alert ID.
 */
export function acknowledgeAlert(
  identifier: string,
  options: AlertActionOptions = {},
  sender: AuthenticatedSender = refusingSender,
): Promise<AlertActionResult> {
  return alertAction("acknowledge", identifier, options, sender);
}

/** closeAlert — POST /v2/alerts/{identifier}/close?identifierType=alias. */
export function closeAlert(
  identifier: string,
  options: AlertActionOptions = {},
  sender: AuthenticatedSender = refusingSender,
): Promise<AlertActionResult> {
  return alertAction("close", identifier, options, sender);
}

/**
 * snoozeAlert — POST /v2/alerts/{alertId}/snooze?identifierType=.
 *
 * `payload.alertId` is an Opsgenie alert id by default (`identifierType`
 * "id"); pass `identifierType: "alias"` to address it by alias.
 */
export async function snoozeAlert(
  payload: SnoozeAlertPayload,
  sender: AuthenticatedSender = refusingSender,
): Promise<AlertActionResult> {
  const path = alertPath("snoozeAlert", payload.alertId, "/snooze", payload.identifierType, "id");
  if (!payload.endTime) {
    throw new ExtensionError(OpsgenieErrorCode.INTERNAL_ERROR, "snoozeAlert requires endTime.");
  }
  return opsgeniePost(sender, path, {
    endTime: payload.endTime,
    ...(payload.note !== undefined ? { note: payload.note } : {}),
  });
}

/** getAlert — GET /v2/alerts/{alertId}?identifierType= (default "id"). */
export async function getAlert(
  alertId: string,
  options: { identifierType?: "id" | "alias" } = {},
  sender: AuthenticatedSender = refusingSender,
): Promise<AlertStatus> {
  const path = alertPath("getAlert", alertId, "", options.identifierType, "id");
  const json = await opsgenieRequest(sender, "GET", path);
  const data = isRecord(json) ? json["data"] : undefined;
  if (!isRecord(data)) throw malformed("getAlert");
  return data as unknown as AlertStatus;
}

/**
 * updateAlert — PATCH /v2/alerts/{alertId}?identifierType= with the update
 * fields (everything but the identifiers) as the JSON body.
 */
export async function updateAlert(
  payload: UpdateAlertPayload,
  sender: AuthenticatedSender = refusingSender,
): Promise<AlertActionResult> {
  const { alertId, identifierType, ...updateBody } = payload;
  const path = alertPath("updateAlert", alertId, "", identifierType, "id");
  return (await opsgenieRequest(sender, "PATCH", path, updateBody)) as AlertActionResult;
}

/** queryOnCall — GET /v2/schedules/{scheduleId}/on-calls. */
export async function queryOnCall(
  scheduleId: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<OnCallResult> {
  if (!scheduleId) {
    throw new ExtensionError(OpsgenieErrorCode.INTERNAL_ERROR, "queryOnCall requires scheduleId.");
  }
  const json = await opsgenieRequest(
    sender,
    "GET",
    `/v2/schedules/${encodeURIComponent(scheduleId)}/on-calls`,
  );
  const data = isRecord(json) ? json["data"] : undefined;
  const parent = isRecord(data) ? data["_parent"] : undefined;
  const parts = isRecord(data) ? data["onCallParticipants"] : undefined;
  if (!isRecord(parent) || typeof parent["id"] !== "string" || !Array.isArray(parts)) {
    throw malformed("queryOnCall");
  }
  return {
    scheduleId: parent["id"],
    participants: parts as OnCallResult["participants"],
  };
}

/** listTeams — GET /v2/teams. */
export async function listTeams(
  sender: AuthenticatedSender = refusingSender,
): Promise<readonly TeamSummary[]> {
  const json = await opsgenieRequest(sender, "GET", "/v2/teams");
  const data = isRecord(json) ? json["data"] : undefined;
  if (!Array.isArray(data)) throw malformed("listTeams");
  return data as TeamSummary[];
}

/** listIntegrations — GET /v2/integrations. */
export async function listIntegrations(
  sender: AuthenticatedSender = refusingSender,
): Promise<readonly IntegrationSummary[]> {
  const json = await opsgenieRequest(sender, "GET", "/v2/integrations");
  const data = isRecord(json) ? json["data"] : undefined;
  if (!Array.isArray(data)) throw malformed("listIntegrations");
  return data as IntegrationSummary[];
}

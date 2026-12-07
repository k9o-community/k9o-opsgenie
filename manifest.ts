/**
 * k9o-opsgenie: Opsgenie alerts connector (Atlassian).
 *
 * Pattern F: Observability. Outbound only in this version.
 *   Outbound: nine alert and lookup operations (src/outbound.ts) hand a request to an injected AuthenticatedSender; in the
 *             deployed functions that is the route sender (src/route-sender.ts), which asks the platform to send it with the
 *             credential bound to the role.
 *   Inbound:  none served. receiveAlertWebhook() (src/) normalises an Opsgenie outgoing-webhook payload but no function receives an
 *             event and the manifest declares no `webhookIngress` and no `webhooks subscribe` grant; both return together, for review,
 *             when an inbound arm ships.
 *
 * This package holds NO vendor credential. The platform sets `Authorization: GenieKey <key>` from the
 * issuer registry's `opsgenie` entry inside its own boundary; the extension never holds, places or sees the key, and no request
 * carries it in a header, a query value or a body.
 *
 * CONNECTION: one role, `opsgenie-api` (vendor issuer `opsgenie`, shape bearer). The registry entry is `bindsOneHost`: the
 * manifest lists both regional hosts (api.opsgenie.com, api.eu.opsgenie.com) and the operator binds exactly one at install, the
 * install's region. Each call names the host through the payload's `region` ("us" by default, or "eu"); the platform refuses a host
 * the operator did not bind. Every operation sends under this role (OPSGENIE_API_ROLE).
 *
 * Operations (all under `opsgenie-api`): createAlert (POST /v2/alerts), acknowledgeAlert, closeAlert, snoozeAlert
 * (POST /v2/alerts/{identifier}/...?identifierType=), getAlert (GET), updateAlert (PATCH), queryOnCall
 * (GET /v2/schedules/{scheduleId}/on-calls), listTeams (GET /v2/teams), listIntegrations (GET /v2/integrations).
 *
 * No `hooks` declared: the validator refuses hooks without surfaces.runtime_api.function, which this package does not have.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const manifest: Manifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "opsgenie",
  name: "Opsgenie",
  version: "1.0.2",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Create and manage Opsgenie alerts from Pathmaker Workflows. US or EU region routing for Atlassian-aligned data residency.",
  permissions: [
    { domain: "egress", action: "authenticated_send", qualifier: ["opsgenie-api"] },
  ],
  requires: [
    { role: "opsgenie-api", issuer: "opsgenie", shape: "bearer", destination_hosts: ["api.opsgenie.com", "api.eu.opsgenie.com"] },
  ],
  surfaces: {
    console: null,
    runtime_api: { spec: "./openapi.yaml" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        { name: "create_alert", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Creates one Opsgenie alert (POST /v2/alerts) from a message, priority, tags and responders." },
        { name: "acknowledge_alert", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Acknowledges one Opsgenie alert by alias or id." },
        { name: "close_alert", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Closes one Opsgenie alert by alias or id." },
        { name: "snooze_alert", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Snoozes one Opsgenie alert until a given end time." },
        { name: "get_alert", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Reads one Opsgenie alert by id or alias." },
        { name: "update_alert", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Updates the priority, message, description or details of one Opsgenie alert." },
        { name: "query_on_call", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Lists who is on call for one Opsgenie schedule." },
        { name: "list_teams", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Lists the Opsgenie teams the integration can see." },
        { name: "list_integrations", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Lists the Opsgenie integrations the integration key can see." },
      ],
    },
  },
  attribution: {
    built_by: "Kilimanjaro",
    function_category: "observability-monitoring",
  },
};

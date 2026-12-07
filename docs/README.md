# Opsgenie

Creates and manages Opsgenie alerts and looks up on-call schedules from workflows.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

Install the extension and bind its credential ([Install and configure](#4-install-and-configure)), then call it from server code.

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
import { createClient } from "@k9o/core";

const k9o = createClient({
  baseUrl: "<gateway-url>",
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const result = await k9o.extensions.get("opsgenie").functions.createAlert({
  region: "us",
  message: "Checkout error rate is high",
  priority: "P2",
});
console.log(result);
```

Backend functions are called with the server SDK only. Values in angle brackets are listed in [Placeholders](#8-placeholders).

Each function has a Platform SDK sample (`.ts`) and a curl sample (`.sh`) in [snippets/illustrative/](snippets/illustrative/).

## 2. What it does and does not do

Each function builds an Opsgenie REST request and sends it through the platform's authenticated-send route. The platform sets `Authorization: GenieKey <key>` itself. The extension never holds or sees the key.

| Function | Opsgenie call | Input |
|---|---|---|
| `create_alert` | `POST /v2/alerts` (message, priority, tags, responders) | `message`; optional `alias`, `description`, `responders`, `visibleTo`, `actions`, `tags`, `details`, `entity`, `source`, `priority`, `note` |
| `acknowledge_alert` | `POST /v2/alerts/{identifier}/acknowledge` | `identifier`; optional `identifierType`, `user`, `note` |
| `close_alert` | `POST /v2/alerts/{identifier}/close` | `identifier`; optional `identifierType`, `user`, `note` |
| `snooze_alert` | `POST /v2/alerts/{identifier}/snooze` (until an end time) | `alertId`, `endTime`; optional `note`, `identifierType` |
| `get_alert` | `GET /v2/alerts/{identifier}` | `alertId`; optional `identifierType` |
| `update_alert` | `PATCH` of priority, message, description or details | `alertId`; `priority`, `message`, `description`, `details`; optional `identifierType` |
| `query_on_call` | `GET /v2/schedules/{schedule_id}/on-calls` | `scheduleId` |
| `list_teams` | `GET /v2/teams` | none |
| `list_integrations` | `GET /v2/integrations` | none |

Alerts are addressed by id or alias. Every function also takes `region`.

It does not:

- Receive Opsgenie events. The extension is outbound only and declares no webhook ingress.

## 3. Requirements

- A credential role named `opsgenie-api` (shape `bearer`).
- One of two regional hosts, `api.opsgenie.com` (US) or `api.eu.opsgenie.com` (EU). You bind exactly one at install. Each call names the region in its `region` field (`us` by default, or `eu`), and the platform refuses a host you did not bind.

## 4. Install and configure

1. Install the extension in your project.
2. Bind the `opsgenie-api` role to your API integration key and exactly one regional host.

Settings: none.

Permissions: `egress authenticated_send` on the `opsgenie-api` role only.

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `OPSGENIE_VALIDATION_ERROR` | `create_alert` has an empty `message`. | Supply a message. |
| `OPSGENIE_INTERNAL_ERROR` | A required field such as `identifier`, `endTime` or `scheduleId` is missing, or Opsgenie answered with an error status or an unreadable body. | Read the message and the status. |
| `OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE` | The platform's authenticated send did not complete, and no Opsgenie response was received. The error details carry `platformStatus` and `platformCode`. | Check that the role is bound and that the request's host and path are inside the binding. |
| `platformCode` shows the host is not bound | The call's `region` differs from the bound host. | Pass the `region` that matches the binding. |

## 6. What it stores and where it sends data

The extension declares no tables.

It sends alert fields and ids to the bound host, `api.opsgenie.com` or `api.eu.opsgenie.com`.

## 7. Limits

- One bound region per install.
- `priority` is `P1` to `P5`.
- Rate limits are those of your Opsgenie account.

## 8. Placeholders

| Placeholder | Stands for | Where to find it |
|---|---|---|
| <gateway-url> | Base URL of your platform API, scheme and host only | From the operator of your deployment |
| <org-slug> | Your organization's slug | Your organization settings |
| <project-slug> | The project the extension is installed in | Your project settings |
| <alert-alias> | The alias of an alert | Your application or Opsgenie |
| <alert-id> | The id of an alert | Opsgenie |
| <end-time> | The time the snooze ends | Your application |
| <schedule-id> | The id of an on-call schedule | Your provider account |
| `$K9O_BASE_URL` | Base URL of your platform API (curl samples) | From the operator of your deployment |
| `$K9O_PROJECT` | The slug of your project (curl samples) | Your project settings |
| `$K9O_API_KEY` | Your project API key, read from the environment | Your project settings |

## 9. Where to go next

- [Extension manifest](../manifest.ts): the functions, permissions and credential roles.
- [License](../LICENSE)

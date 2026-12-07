import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import * as main from "../src/main.ts";
import { install, uninstall, receiveAlertWebhook, RETIRED_MESSAGE } from "../src/main.ts";
import { OpsgenieErrorCode } from "../src/error.ts";

describe("opsgenie manifest", () => {
  test("slug is 'opsgenie'", () => {
    expect(manifest.slug).toBe("opsgenie");
  });

  test("attribution.trailblazer is omitted (platform-assigned)", () => {
    expect(manifest.attribution?.trailblazer).toBeUndefined();
  });

  test("declares no webhooks subscribe: nothing receives an event", () => {
    expect(manifest.permissions.find((p) => p.domain === "webhooks")).toBeUndefined();
  });

  test("declares no hooks and no webhookIngress", () => {
    expect(manifest.hooks).toBeUndefined();
    expect((manifest as Record<string, unknown>)["webhookIngress"]).toBeUndefined();
  });

  test("declares the credential role and the grant, not a key or a header", () => {
    expect((manifest.requires ?? []).map((r) => r.role)).toEqual(["opsgenie-api"]);
    const text = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(text).not.toContain("PENDING platform support");
  });
});

describe("opsgenie install (retired)", () => {
  test("refuses with OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE whatever it is given", async () => {
    const inputs = [[], [{ config: { OPSGENIE_API_KEY: "og-live-key", OPSGENIE_REGION: "eu" } }], [{}, {}]];
    for (const args of inputs) {
      let e: unknown;
      try {
        await install(...args);
      } catch (x) {
        e = x;
      }
      expect((e as { code?: string }).code).toBe(OpsgenieErrorCode.CREDENTIAL_BROKER_UNAVAILABLE);
      expect((e as Error).message).toBe(RETIRED_MESSAGE);
    }
  });

  test("uninstall is a harmless no-op", () => {
    expect(uninstall()).toBeUndefined();
  });

  test("main.ts re-exports the outbound seam", () => {
    for (const k of ["createAlert", "acknowledgeAlert", "closeAlert", "refusingSender", "OPSGENIE_API_ROLE"]) {
      expect((main as Record<string, unknown>)[k]).toBeDefined();
    }
  });
});

describe("opsgenie receiveAlertWebhook", () => {
  test("normalises outgoing-webhook payload", () => {
    const payload = {
      action: "Create",
      alert: {
        alertId: "alert-001",
        alias: "db-latency",
        message: "DB latency over 500ms",
        description: "p99 latency exceeded threshold for 5 minutes",
        priority: "P2",
        source: "monitoring",
        status: "open",
        tags: ["db", "perf"],
        createdAt: 1715000000000,
        updatedAt: 1715000010000,
      },
    };

    const event = receiveAlertWebhook(payload);
    expect(event.action).toBe("Create");
    expect(event.alertId).toBe("alert-001");
    expect(event.alias).toBe("db-latency");
    expect(event.priority).toBe("P2");
    expect(event.tags).toEqual(["db", "perf"]);
    expect(event.createdAtMs).toBe(1715000000000);
    expect(event.updatedAtMs).toBe(1715000010000);
  });

  test("flat payload and defaults", () => {
    const e = receiveAlertWebhook({ action: "Close", id: "x", createdAt: 5 });
    expect(e.alertId).toBe("x");
    expect(e.priority).toBe("P3");
    expect(e.tags).toEqual([]);
    expect(e.updatedAtMs).toBe(5);
  });
});

describe("no vendor-credential custody in src", () => {
  const srcDir = join(import.meta.dir, "..", "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));

  test("src has files to check", () => {
    expect(files).toContain("outbound.ts");
  });

  test("no src file mentions kibo, client_secret, refresh_token, Authorization or process.env", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), "utf8");
      // route-sender.ts sends the plugin token to the platform's own route as `authorization`; nothing else may name it.
      const needles = f === "route-sender.ts" ? [/kibo/i, /client_secret/i, /refresh_token/i, /process\.env/] : [/kibo/i, /client_secret/i, /refresh_token/i, /authorization/i, /process\.env/];
      for (const needle of needles) {
        if (needle.test(text)) offenders.push(`${f}: ${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("outbound.ts does not import the extension client or call fetch", () => {
    const text = readFileSync(join(srcDir, "outbound.ts"), "utf8");
    expect(text).not.toContain("@k9o/extension-runtime");
    expect(/\bfetch\s*\(/.test(text)).toBe(false);
  });
});

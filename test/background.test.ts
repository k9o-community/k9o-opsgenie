import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import { operations, splitRegion } from "../src/operations.ts";
import { createRouteSender, OPSGENIE_ORIGINS } from "../src/route-sender.ts";
import { refusingSender, type AuthenticatedSender, type SenderRequest } from "../src/outbound.ts";

const bg = readFileSync(join(import.meta.dir, "..", "src", "background.ts"), "utf8");
const declared = (manifest.surfaces.background_logic as { functions: readonly { name: string; runtime: string; tier: string; entry_point: string; description: string }[] }).functions as readonly { name: string; runtime: string; tier: string; entry_point: string; description: string }[];

describe("opsgenie sandbox functions", () => {
  test("declared function names equal the operations background.ts registers (one loop over every operation)", () => {
    expect(bg).toContain("Object.keys(operations)");
    expect(bg).toContain("registry.functions.handle(name");
    expect(Object.keys(operations).sort()).toEqual(declared.map((f) => f.name).sort());
  });

  test("each entry is a bun sandbox function on src/background.ts with a description", () => {
    expect(declared).toHaveLength(9);
    for (const f of declared) {
      expect(f).toMatchObject({ runtime: "bun", tier: "sandbox", entry_point: "src/background.ts" });
      expect(f.description.length).toBeGreaterThan(10);
    }
    expect(manifest.surfaces.background_logic?.runtime_tier).toBe("wasm");
  });

  test("background.ts builds a route sender per frame and never the refusing sender", () => {
    expect(bg).toContain("createRouteSender");
    expect(bg).not.toContain("refusingSender");
  });

  test("every operation refuses with OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE under refusingSender (no sender, no request)", async () => {
    for (const name of Object.keys(operations) as (keyof typeof operations)[]) {
      await expect(operations[name]({ message: "m", identifier: "a", alertId: "a", endTime: "2026-01-01T00:00:00Z", scheduleId: "s" }, refusingSender)).rejects.toMatchObject({ code: "OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE" });
    }
  });
});

describe("opsgenie function dispatch", () => {
  function fake(body: unknown) {
    const calls: { role: string; request: SenderRequest }[] = [];
    const sender: AuthenticatedSender = {
      async send(role, request) {
        calls.push({ role, request });
        return { status: 200, headers: {}, body: JSON.stringify(body) };
      },
    };
    return { sender, calls };
  }
  const ACT = { result: "ok", took: 0.1, requestId: "r1" };

  const cases: [keyof typeof operations, Record<string, unknown>, unknown, string, string][] = [
    ["create_alert", { message: "down" }, ACT, "POST", "/v2/alerts"],
    ["acknowledge_alert", { identifier: "al 1" }, ACT, "POST", "/v2/alerts/al%201/acknowledge?identifierType=alias"],
    ["close_alert", { identifier: "al1", identifierType: "id" }, ACT, "POST", "/v2/alerts/al1/close?identifierType=id"],
    ["snooze_alert", { alertId: "a1", endTime: "2026-01-01T00:00:00Z" }, ACT, "POST", "/v2/alerts/a1/snooze?identifierType=id"],
    ["get_alert", { alertId: "a1", identifierType: "alias" }, { data: { id: "a1" } }, "GET", "/v2/alerts/a1?identifierType=alias"],
    ["update_alert", { alertId: "a1", priority: "P1" }, ACT, "PATCH", "/v2/alerts/a1?identifierType=id"],
    ["query_on_call", { scheduleId: "s1" }, { data: { _parent: { id: "s1" }, onCallParticipants: [] } }, "GET", "/v2/schedules/s1/on-calls"],
    ["list_teams", {}, { data: [] }, "GET", "/v2/teams"],
    ["list_integrations", {}, { data: [] }, "GET", "/v2/integrations"],
  ];

  test.each(cases)("%s dispatches to its outbound operation with the injected sender", async (name, payload, reply, method, url) => {
    const { sender, calls } = fake(reply);
    await operations[name](payload, sender);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role).toBe("opsgenie-api");
    expect(calls[0]!.request).toMatchObject({ method, url });
  });
});

describe("opsgenie credential grants and placement", () => {
  test("requires pins exactly one vendor role on issuer opsgenie (both regional hosts), with no purpose", () => {
    expect(manifest.requires).toEqual([
      { role: "opsgenie-api", issuer: "opsgenie", shape: "bearer", destination_hosts: ["api.opsgenie.com", "api.eu.opsgenie.com"] },
    ]);
    expect((manifest.requires![0] as Record<string, unknown>).purpose).toBeUndefined();
  });

  test("the permissions are exactly one authenticated_send for opsgenie-api and nothing else", () => {
    expect(manifest.permissions).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["opsgenie-api"] }]);
  });

  test("every function sends through the route: no request carries a key in the url, a header or a body; the host is the region's", async () => {
    const payloads: Record<string, Record<string, unknown>> = {
      create_alert: { message: "down", priority: "P1" },
      acknowledge_alert: { identifier: "al1" },
      close_alert: { identifier: "al1" },
      snooze_alert: { alertId: "a1", endTime: "2026-01-01T00:00:00Z" },
      get_alert: { alertId: "a1" },
      update_alert: { alertId: "a1", priority: "P2" },
      query_on_call: { scheduleId: "s1" },
      list_teams: {},
      list_integrations: {},
    };
    const reply = { data: { id: "x", _parent: { id: "s1" }, onCallParticipants: [] }, result: "ok", took: 0, requestId: "r" };
    for (const region of ["us", "eu"] as const) {
      const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
      const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
        posted.push({ url, headers: init.headers, body: init.body });
        const target = (JSON.parse(init.body) as { url: string }).url;
        const answer = /\/v2\/(teams|integrations)$/.test(target) ? { data: [] } : reply;
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: { status: 200, headers: {}, body: Buffer.from(JSON.stringify(answer)).toString("base64"), bodyEncoding: "base64" } }) };
      };
      for (const [name, op] of Object.entries(operations)) {
        const { region: r, payload } = splitRegion({ ...payloads[name], region });
        const sender = createRouteSender({ baseUrl: "https://gw.example.test", projectSlug: "p", extensionSlug: "opsgenie", pluginToken: "tok-plugin" }, OPSGENIE_ORIGINS[r], fetchImpl);
        await (op as (p: Record<string, unknown>, s: typeof sender) => Promise<unknown>)(payload, sender);
      }
      expect(posted).toHaveLength(9);
      for (const c of posted) {
        const sent = JSON.parse(c.body) as { method: string; url: string; headers?: Record<string, string>; body?: string; path?: string };
        const u = new URL(sent.url);
        expect(u.origin).toBe(OPSGENIE_ORIGINS[region]);
        expect(["api.opsgenie.com", "api.eu.opsgenie.com"]).toContain(u.host);
        expect([...u.searchParams.keys()].filter((k) => k !== "identifierType")).toEqual([]);
        expect(sent.path).toBeUndefined();
        const names = Object.keys(sent.headers ?? {}).map((n) => n.toLowerCase()).sort();
        expect(names.filter((n) => n !== "accept" && n !== "content-type")).toEqual([]);
        expect(JSON.stringify(sent).toLowerCase()).not.toContain("geniekey");
        // the only credential on the wire from this code is the plugin token, to the platform's own route
        expect(Object.keys(c.headers).sort()).toEqual(["authorization", "content-type"]);
        expect(c.url).toBe("https://gw.example.test/@p/extensions/opsgenie/credentials/opsgenie-api/send");
        // the region is routing, not content
        expect(sent.body ?? "").not.toContain('"region"');
      }
    }
  });

  test("region must be us or eu; a bad region is refused, and the default is us", () => {
    expect(() => splitRegion({ region: "ap" })).toThrow();
    expect(splitRegion({}).region).toBe("us");
    expect(splitRegion({ message: "m", region: "eu" }).payload).toEqual({ message: "m" });
  });
});

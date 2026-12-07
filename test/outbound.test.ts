import { describe, expect, test } from "bun:test";
import {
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
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "../src/outbound.ts";
import { ExtensionError } from "../src/error.ts";

type Call = { role: string; request: SenderRequest };

function fakeSender(
  res: Partial<SenderResponse> | ((r: SenderRequest) => Partial<SenderResponse>),
): { sender: AuthenticatedSender; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    sender: {
      async send(role, request) {
        calls.push({ role, request });
        const r = typeof res === "function" ? res(request) : res;
        return { status: 200, headers: {}, body: "", ...r };
      },
    },
  };
}

async function err(p: Promise<unknown>): Promise<ExtensionError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExtensionError);
    return e as ExtensionError;
  }
  throw new Error("expected rejection");
}

const RESULT = { result: "Request will be processed", took: 0.15, requestId: "req-abc" };
const ACCEPTED = { status: 202, body: JSON.stringify(RESULT) };

function expectNoCredentialHeaders(r: SenderRequest) {
  expect(r.headers).toEqual({ "Content-Type": "application/json", Accept: "application/json" });
  const names = Object.keys(r.headers!).map((h) => h.toLowerCase());
  expect(names).not.toContain("authorization");
  expect(names.some((n) => n.includes("key"))).toBe(false);
  expect(r.url.includes("://")).toBe(false);
  expect(JSON.stringify(r)).not.toContain("GenieKey");
}

describe("createAlert request shape", () => {
  test("POST /v2/alerts with the options as the body, no credential header", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    const opts = { message: "DB latency spike", priority: "P1" as const, alias: "db-latency", tags: ["db"] };
    const out = await createAlert(opts, sender);
    expect(out).toEqual(RESULT);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role).toBe(OPSGENIE_API_ROLE);
    expect(OPSGENIE_API_ROLE).toBe("opsgenie-api");
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/v2/alerts");
    expectNoCredentialHeaders(r);
    expect(JSON.parse(r.body!)).toEqual(opts);
  });

  test("message validation: empty -> VALIDATION_ERROR, 131 chars -> INTERNAL_ERROR, 130 ok", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    expect((await err(createAlert({ message: "" }, sender))).code).toBe("OPSGENIE_VALIDATION_ERROR");
    expect((await err(createAlert({ message: "   " }, sender))).code).toBe("OPSGENIE_VALIDATION_ERROR");
    const long = await err(createAlert({ message: "x".repeat(131) }, sender));
    expect(long.code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect(long.message).toContain("130-character limit");
    expect(calls).toHaveLength(0);
    await createAlert({ message: "x".repeat(130) }, sender);
    expect(calls).toHaveLength(1);
  });
});

describe("acknowledgeAlert / closeAlert request shape", () => {
  test("acknowledge: alias by default, user and note in body", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    await acknowledgeAlert("db-latency", { user: "alice@acme.com", note: "looking" }, sender);
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/v2/alerts/db-latency/acknowledge?identifierType=alias");
    expectNoCredentialHeaders(r);
    expect(JSON.parse(r.body!)).toEqual({ user: "alice@acme.com", note: "looking" });
  });

  test("close: explicit id type, empty body, identifier is URL-encoded", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    await closeAlert("a/b c", { identifierType: "id" }, sender);
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/v2/alerts/a%2Fb%20c/close?identifierType=id");
    expectNoCredentialHeaders(r);
    expect(JSON.parse(r.body!)).toEqual({});
  });

  test("missing identifier rejects without a call", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    const a = await err(acknowledgeAlert("", {}, sender));
    expect(a.code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect(a.message).toBe("acknowledgeAlert requires identifier.");
    const c = await err(closeAlert("", {}, sender));
    expect(c.message).toBe("closeAlert requires identifier.");
    expect(calls).toHaveLength(0);
  });
});

describe("response and error mapping", () => {
  const run = (res: Partial<SenderResponse>) => createAlert({ message: "m" }, fakeSender(res).sender);

  test("200 and 202 both succeed", async () => {
    expect(await run({ status: 200, body: JSON.stringify(RESULT) })).toEqual(RESULT);
    expect(await run(ACCEPTED)).toEqual(RESULT);
  });

  test("non-2xx -> OPSGENIE_INTERNAL_ERROR keeping the legacy message shape", async () => {
    for (const status of [301, 401, 422, 429, 500]) {
      const e = await err(run({ status, body: "nope" }));
      expect(e.code).toBe("OPSGENIE_INTERNAL_ERROR");
      expect(e.message).toBe(`Opsgenie API error ${status}: nope`);
      expect(e.details?.["status"]).toBe(status);
    }
    expect((await err(run({ status: 500, body: "" }))).message).toBe("Opsgenie API error 500: (unreadable)");
  });

  test("non-JSON 2xx -> OPSGENIE_INTERNAL_ERROR", async () => {
    expect((await err(run({ status: 202, body: "<html>" }))).code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect((await err(run({ status: 202, body: "" }))).code).toBe("OPSGENIE_INTERNAL_ERROR");
  });
});

function expectNoCredentialGet(r: SenderRequest) {
  expect(r.headers).toEqual({ Accept: "application/json" });
  expect(r.body).toBeUndefined();
  expect(r.url.includes("://")).toBe(false);
  expect(JSON.stringify(r)).not.toContain("GenieKey");
}

describe("snoozeAlert", () => {
  test("POST snooze with id type by default, endTime and note in body", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    const out = await snoozeAlert({ alertId: "a/b c", endTime: "2026-10-12T10:00:00Z", note: "later" }, sender);
    expect(out).toEqual(RESULT);
    expect(calls[0]!.role).toBe(OPSGENIE_API_ROLE);
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/v2/alerts/a%2Fb%20c/snooze?identifierType=id");
    expectNoCredentialHeaders(r);
    expect(JSON.parse(r.body!)).toEqual({ endTime: "2026-10-12T10:00:00Z", note: "later" });
  });

  test("alias type and no note", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    await snoozeAlert({ alertId: "db-latency", endTime: "t", identifierType: "alias" }, sender);
    expect(calls[0]!.request.url).toBe("/v2/alerts/db-latency/snooze?identifierType=alias");
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ endTime: "t" });
  });

  test("missing alertId or endTime rejects without a call", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    const a = await err(snoozeAlert({ alertId: "", endTime: "t" }, sender));
    expect(a.code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect(a.message).toBe("snoozeAlert requires identifier.");
    const b = await err(snoozeAlert({ alertId: "x", endTime: "" }, sender));
    expect(b.code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect(b.message).toBe("snoozeAlert requires endTime.");
    expect(calls).toHaveLength(0);
  });

  test("404 -> OPSGENIE_INTERNAL_ERROR with status", async () => {
    const e = await err(snoozeAlert({ alertId: "x", endTime: "t" }, fakeSender({ status: 404, body: "gone" }).sender));
    expect(e.code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect(e.message).toBe("Opsgenie API error 404: gone");
    expect(e.details?.["status"]).toBe(404);
  });
});

describe("getAlert", () => {
  const ALERT = { id: "i1", tinyId: "7", alias: "a", message: "m", status: "open", priority: "P2", createdAt: "c", updatedAt: "u" };

  test("GET with id type by default, returns data", async () => {
    const { sender, calls } = fakeSender({ body: JSON.stringify({ data: ALERT, requestId: "r" }) });
    expect(await getAlert("a b", {}, sender)).toEqual(ALERT);
    const r = calls[0]!.request;
    expect(r.method).toBe("GET");
    expect(r.url).toBe("/v2/alerts/a%20b?identifierType=id");
    expectNoCredentialGet(r);
  });

  test("alias type", async () => {
    const { sender, calls } = fakeSender({ body: JSON.stringify({ data: ALERT }) });
    await getAlert("al", { identifierType: "alias" }, sender);
    expect(calls[0]!.request.url).toBe("/v2/alerts/al?identifierType=alias");
  });

  test("validation, status, non-JSON and bad shape", async () => {
    const { sender, calls } = fakeSender({ body: "{}" });
    expect((await err(getAlert("", {}, sender))).message).toBe("getAlert requires identifier.");
    expect(calls).toHaveLength(0);
    expect((await err(getAlert("x", {}, fakeSender({ status: 429, body: "slow" }).sender))).message).toBe(
      "Opsgenie API error 429: slow",
    );
    expect((await err(getAlert("x", {}, fakeSender({ body: "<html>" }).sender))).message).toContain("non-JSON");
    for (const body of ["{}", '{"data":null}', '{"data":[]}', "[]", "null"]) {
      const e = await err(getAlert("x", {}, fakeSender({ body }).sender));
      expect(e.code).toBe("OPSGENIE_INTERNAL_ERROR");
      expect(e.message).toContain("unexpected response shape for getAlert");
    }
  });
});

describe("updateAlert", () => {
  test("PATCH with update fields only in body (no identifiers)", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    const out = await updateAlert(
      { alertId: "i/1", priority: "P1", message: "m2", description: "d", details: { k: "v" } },
      sender,
    );
    expect(out).toEqual(RESULT);
    const r = calls[0]!.request;
    expect(r.method).toBe("PATCH");
    expect(r.url).toBe("/v2/alerts/i%2F1?identifierType=id");
    expectNoCredentialHeaders(r);
    expect(JSON.parse(r.body!)).toEqual({ priority: "P1", message: "m2", description: "d", details: { k: "v" } });
  });

  test("alias type is a query parameter, not a body field", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    await updateAlert({ alertId: "al", identifierType: "alias", priority: "P3" }, sender);
    expect(calls[0]!.request.url).toBe("/v2/alerts/al?identifierType=alias");
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ priority: "P3" });
  });

  test("validation, status and non-JSON mapping", async () => {
    const { sender, calls } = fakeSender(ACCEPTED);
    expect((await err(updateAlert({ alertId: "" }, sender))).message).toBe("updateAlert requires identifier.");
    expect(calls).toHaveLength(0);
    expect((await err(updateAlert({ alertId: "x" }, fakeSender({ status: 500, body: "boom" }).sender))).message).toBe(
      "Opsgenie API error 500: boom",
    );
    expect((await err(updateAlert({ alertId: "x" }, fakeSender({ status: 202, body: "" }).sender))).code).toBe(
      "OPSGENIE_INTERNAL_ERROR",
    );
  });
});

describe("queryOnCall", () => {
  const BODY = {
    data: {
      _parent: { id: "sch-1", name: "Primary", enabled: true },
      onCallParticipants: [{ id: "u1", name: "alice@acme.com", type: "user" }],
    },
  };

  test("GET on-calls, maps schedule id and participants", async () => {
    const { sender, calls } = fakeSender({ body: JSON.stringify(BODY) });
    const out = await queryOnCall("sch/1", sender);
    expect(out).toEqual({ scheduleId: "sch-1", participants: BODY.data.onCallParticipants });
    const r = calls[0]!.request;
    expect(r.method).toBe("GET");
    expect(r.url).toBe("/v2/schedules/sch%2F1/on-calls");
    expectNoCredentialGet(r);
  });

  test("validation, status and bad shape", async () => {
    const { sender, calls } = fakeSender({ body: "{}" });
    const v = await err(queryOnCall("", sender));
    expect(v.code).toBe("OPSGENIE_INTERNAL_ERROR");
    expect(v.message).toBe("queryOnCall requires scheduleId.");
    expect(calls).toHaveLength(0);
    expect((await err(queryOnCall("s", fakeSender({ status: 404, body: "nf" }).sender))).message).toBe(
      "Opsgenie API error 404: nf",
    );
    for (const body of [
      "{}",
      '{"data":{"_parent":{"id":"s"}}}',
      '{"data":{"onCallParticipants":[]}}',
      '{"data":{"_parent":{"id":5},"onCallParticipants":[]}}',
    ]) {
      expect((await err(queryOnCall("s", fakeSender({ body }).sender))).message).toContain(
        "unexpected response shape for queryOnCall",
      );
    }
  });
});

describe("listTeams / listIntegrations", () => {
  test("listTeams: GET /v2/teams returns data", async () => {
    const teams = [{ id: "t1", name: "ops" }];
    const { sender, calls } = fakeSender({ body: JSON.stringify({ data: teams }) });
    expect(await listTeams(sender)).toEqual(teams);
    const r = calls[0]!.request;
    expect(r.method).toBe("GET");
    expect(r.url).toBe("/v2/teams");
    expectNoCredentialGet(r);
  });

  test("listIntegrations: GET /v2/integrations returns data", async () => {
    const ints = [{ id: "i1", name: "api", type: "API" }];
    const { sender, calls } = fakeSender({ body: JSON.stringify({ data: ints }) });
    expect(await listIntegrations(sender)).toEqual(ints);
    const r = calls[0]!.request;
    expect(r.method).toBe("GET");
    expect(r.url).toBe("/v2/integrations");
    expectNoCredentialGet(r);
  });

  test("status, non-JSON and non-array data", async () => {
    for (const op of [listTeams, listIntegrations]) {
      expect((await err(op(fakeSender({ status: 401, body: "no" }).sender))).message).toBe("Opsgenie API error 401: no");
      expect((await err(op(fakeSender({ body: "x" }).sender))).message).toContain("non-JSON");
      expect((await err(op(fakeSender({ body: '{"data":{}}' }).sender))).message).toContain("unexpected response shape");
      expect((await err(op(fakeSender({ body: "{}" }).sender))).code).toBe("OPSGENIE_INTERNAL_ERROR");
    }
  });
});

describe("refusingSender (production default)", () => {
  test("rejects with OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE and makes no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const D = "OPSGENIE_CREDENTIAL_BROKER_UNAVAILABLE";
      const direct = await err(refusingSender.send(OPSGENIE_API_ROLE, { method: "POST", url: "/v2/alerts" }));
      expect(direct.code).toBe(D);
      expect(direct.message).toContain("authenticated sender");

      expect((await err(createAlert({ message: "m" }, refusingSender))).code).toBe(D);
      // Default argument is the refusing sender too.
      expect((await err(createAlert({ message: "m" }))).code).toBe(D);
      expect((await err(acknowledgeAlert("a"))).code).toBe(D);
      expect((await err(closeAlert("a"))).code).toBe(D);
      expect((await err(snoozeAlert({ alertId: "a", endTime: "t" }))).code).toBe(D);
      expect((await err(getAlert("a"))).code).toBe(D);
      expect((await err(updateAlert({ alertId: "a" }))).code).toBe(D);
      expect((await err(queryOnCall("s"))).code).toBe(D);
      expect((await err(listTeams())).code).toBe(D);
      expect((await err(listIntegrations())).code).toBe(D);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

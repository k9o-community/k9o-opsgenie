/**
 * The packaged sandbox function for opsgenie: one invoke server serving the nine alert and lookup operations in
 * src/outbound.ts. `bun run build:function` bundles it to dist/function/background.js.
 *
 * The plugin token rides each frame, so each call builds its own route sender; the registry client is built from an inert boot
 * context and does no I/O. The API integration key is bound to the `opsgenie-api` role by the platform, which sets
 * the GenieKey credential header inside its boundary; this code never holds it. `region` ("us" by default, or "eu") picks the
 * Opsgenie host for the call; the operator binds one host and the platform refuses the other.
 */
import { createExtensionClient, dispatchContextFromFrame, startInvokeServer } from "@k9o/extension-runtime";
import { operations, splitRegion } from "./operations.ts";
import { createRouteSender, OPSGENIE_ORIGINS } from "./route-sender.ts";

const EXTENSION_SLUG = "opsgenie";

const registry = createExtensionClient({
  context: { pluginToken: "boot-inert", baseUrl: "http://127.0.0.1:0", projectId: "boot", projectSlug: "boot" },
});

for (const name of Object.keys(operations) as (keyof typeof operations)[]) {
  registry.functions.handle(name, async (req) => {
    const { region, payload } = splitRegion(req.payload);
    const ctx = dispatchContextFromFrame(req.context).client;
    const { baseUrl, projectSlug, pluginToken } = ctx;
    if (baseUrl === undefined || projectSlug === undefined || pluginToken === undefined) {
      throw new Error("dispatch context incomplete: the frame carries no baseUrl, projectSlug or pluginToken");
    }
    const sender = createRouteSender({ baseUrl, projectSlug, extensionSlug: ctx.extensionSlug ?? EXTENSION_SLUG, pluginToken }, OPSGENIE_ORIGINS[region]);
    return operations[name](payload, sender);
  });
}

startInvokeServer(registry.functions, { bff: registry.bff, hooks: registry.hooks });

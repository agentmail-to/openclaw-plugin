import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { describe, expect, it } from "vitest";
import { agentMailPlugin } from "./channel.js";
import type { ResolvedAgentMailAccount } from "./types.js";

const baseAccount: ResolvedAgentMailAccount = {
  accountId: "default",
  enabled: true,
  apiKey: "am_test_key",
  inboxId: "agent@example.com",
  webhookSecret: undefined,
  webhookPath: "/webhooks/agentmail",
  dmPolicy: "allowlist",
  allowFrom: ["user@example.com"],
  mediaMaxBytes: 10 * 1024 * 1024,
};

const emptyCfg = {} as OpenClawConfig;

describe("agentMailPlugin.status.buildAccountSnapshot", () => {
  it("merges live runtime lifecycle fields for a running account", async () => {
    const snapshot = await agentMailPlugin.status?.buildAccountSnapshot?.({
      account: baseAccount,
      cfg: emptyCfg,
      runtime: {
        accountId: baseAccount.accountId,
        running: true,
        lastStartAt: 1_700_000_000_000,
        lastStopAt: null,
        lastError: null,
      },
    });

    expect(snapshot).toMatchObject({
      accountId: "default",
      name: "agent@example.com",
      enabled: true,
      configured: true,
      running: true,
      lastStartAt: 1_700_000_000_000,
      lastStopAt: null,
      lastError: null,
      statusState: "configured",
    });
  });

  it("defaults running to false when no runtime snapshot is present", async () => {
    const snapshot = await agentMailPlugin.status?.buildAccountSnapshot?.({
      account: baseAccount,
      cfg: emptyCfg,
    });

    expect(snapshot).toMatchObject({
      accountId: "default",
      enabled: true,
      configured: true,
      running: false,
      lastStartAt: null,
      lastStopAt: null,
      lastError: null,
      statusState: "configured",
    });
  });

  it("preserves stopped runtime errors and probe results", async () => {
    const snapshot = await agentMailPlugin.status?.buildAccountSnapshot?.({
      account: baseAccount,
      cfg: emptyCfg,
      runtime: {
        accountId: baseAccount.accountId,
        running: false,
        lastStartAt: 1_700_000_000_000,
        lastStopAt: 1_700_000_060_000,
        lastError: "socket closed",
      },
      probe: {
        ok: false,
        inboxId: baseAccount.inboxId,
        ingressMode: "websocket",
        error: "unauthorized",
      },
    });

    expect(snapshot).toMatchObject({
      running: false,
      lastStartAt: 1_700_000_000_000,
      lastStopAt: 1_700_000_060_000,
      lastError: "socket closed",
      probe: {
        ok: false,
        inboxId: baseAccount.inboxId,
        ingressMode: "websocket",
        error: "unauthorized",
      },
    });
  });

  it("forces running to false for disabled and unconfigured accounts", async () => {
    const disabled = await agentMailPlugin.status?.buildAccountSnapshot?.({
      account: { ...baseAccount, enabled: false },
      cfg: emptyCfg,
      runtime: { accountId: baseAccount.accountId, running: true },
    });
    expect(disabled).toMatchObject({
      enabled: false,
      configured: true,
      running: false,
      statusState: "disabled",
    });

    const unconfigured = await agentMailPlugin.status?.buildAccountSnapshot?.({
      account: { ...baseAccount, apiKey: "" },
      cfg: emptyCfg,
      runtime: { accountId: baseAccount.accountId, running: true },
    });
    expect(unconfigured).toMatchObject({
      enabled: true,
      configured: false,
      running: false,
      statusState: "unconfigured",
    });
  });
});

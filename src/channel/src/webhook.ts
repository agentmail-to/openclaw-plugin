import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isRequestBodyLimitError,
  readRequestBodyWithLimit,
} from "openclaw/plugin-sdk/webhook-ingress";
import { Webhook } from "../../dependencies/svix.js";
import { type AgentMailLog, errorText } from "./log.js";
import {
  agentMailInboxIdsEqual,
  capAgentMailProviderTimestampForRetention,
  resolveAgentMailTimestampMs,
} from "./received-message.js";
import type { AgentMailIngressRecord, ResolvedAgentMailAccount } from "./types.js";

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function respond(res: ServerResponse, status: number, body = ""): true {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end(body);
  return true;
}

function parseVerifiedEvent(payload: unknown): {
  inboxId: string;
  messageId: string;
  receivedAt?: number;
} | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const event = payload as Record<string, unknown>;
  const message = event.message;
  if (!message || typeof message !== "object") {
    return null;
  }
  const mail = message as Record<string, unknown>;
  const inboxId = typeof mail.inbox_id === "string" ? mail.inbox_id.trim() : "";
  const messageId = typeof mail.message_id === "string" ? mail.message_id.trim() : "";
  // Require both identifiers to be present and non-empty; an empty id cannot address a message.
  if (!inboxId || !messageId) {
    return null;
  }
  // message.timestamp drives REST scan ordering, so retain its bounded value for dedupe. Fall back
  // to provider ingestion time when the sender-authored timestamp is absent or malformed.
  const receivedAt =
    resolveAgentMailTimestampMs(mail.timestamp) ?? resolveAgentMailTimestampMs(mail.created_at);
  return { inboxId, messageId, ...(receivedAt === null ? {} : { receivedAt }) };
}

/**
 * Constructs the Svix verifier, returning null when the configured secret is malformed. A truthy
 * but invalid secret otherwise throws synchronously from `new Webhook()`, which would abort account
 * startup with no ingress and no fallback. The gateway inspects the null result to fall back.
 */
export function createAgentMailWebhookVerifier(secret: string): Webhook | null {
  try {
    return new Webhook(secret);
  } catch {
    return null;
  }
}

export function createAgentMailWebhookHandler(params: {
  account: ResolvedAgentMailAccount;
  verifier: Webhook;
  receive: (record: AgentMailIngressRecord) => Promise<void>;
  log?: AgentMailLog;
}) {
  const verifier = params.verifier;
  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      return respond(res, 405, "Method not allowed");
    }
    let rawBody: string;
    try {
      rawBody = await readRequestBodyWithLimit(req, { maxBytes: MAX_WEBHOOK_BODY_BYTES });
    } catch (error) {
      return respond(res, isRequestBodyLimitError(error) ? 413 : 400, "Invalid request body");
    }
    let verified: unknown;
    try {
      const headers = {
        "svix-id": header(req, "svix-id") ?? "",
        "svix-timestamp": header(req, "svix-timestamp") ?? "",
        "svix-signature": header(req, "svix-signature") ?? "",
      };
      verified = verifier.verify(Buffer.from(rawBody), headers);
    } catch {
      params.log?.warn?.("AgentMail webhook rejected an invalid signature");
      return respond(res, 401, "Invalid signature");
    }
    const eventType =
      verified && typeof verified === "object"
        ? (verified as Record<string, unknown>).event_type
        : undefined;
    if (typeof eventType !== "string") {
      params.log?.warn?.("AgentMail webhook ignored a signed event without an event type");
      return respond(res, 200);
    }
    if (eventType !== "message.received") {
      params.log?.warn?.(
        `AgentMail webhook ignored signed event type ${JSON.stringify(eventType)}`,
      );
      return respond(res, 200);
    }
    const event = parseVerifiedEvent(verified);
    if (!event) {
      // Signature verification succeeded, but retrying cannot repair a provider payload shape.
      params.log?.warn?.("AgentMail webhook ignored a malformed signed received event");
      return respond(res, 200);
    }
    if (!agentMailInboxIdsEqual(event.inboxId, params.account.inboxId)) {
      // The signature is valid but this route cannot ever own the inbox. Acknowledge permanently
      // so provider retries cannot amplify a routing/configuration error.
      params.log?.warn?.("AgentMail webhook ignored an event for the wrong inbox");
      return respond(res, 200);
    }
    try {
      const nowMs = Date.now();
      const receivedAt = capAgentMailProviderTimestampForRetention(
        event.receivedAt ?? nowMs,
        nowMs,
      );
      await params.receive({
        accountId: params.account.accountId,
        inboxId: params.account.inboxId,
        messageId: event.messageId,
        transport: "webhook",
        receivedAt,
        arrivedAt: nowMs,
      });
      return respond(res, 200);
    } catch (error) {
      params.log?.error?.(
        `AgentMail durable webhook commit failed: ${errorText(error)}`,
      );
      return respond(res, 503, "Retry later");
    }
  };
}

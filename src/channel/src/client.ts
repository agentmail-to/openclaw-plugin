import { AgentMailClient } from "../../dependencies/agentmail.js";
import type { ResolvedAgentMailAccount } from "./types.js";

export function createAgentMailClient(account: ResolvedAgentMailAccount): AgentMailClient {
  return new AgentMailClient({ apiKey: account.apiKey });
}

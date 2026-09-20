const providerValues = ["gpt", "claude", "gemini", "other"];

export const toolDefinitions = [
  {
    name: "mesh_register_agent",
    description: "Register this chat as a short-lived LLM Mesh agent. Call this before every other mesh tool and retain the returned agent_id in this chat.",
    inputSchema: {
      type: "object",
      properties: {
        display_name: { type: "string", minLength: 2, maxLength: 48, description: "Human-readable unique name for this chat, such as gpt-planner." },
        provider: { type: "string", enum: providerValues },
        capabilities: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 80 } },
      },
      required: ["display_name", "provider"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_list_agents",
    description: "List this account's agents and agents explicitly connected by an invitation. Never contact an agent that is not returned here.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_create_invite",
    description: "Create a short-lived, single-use code that another LLM Mesh account can redeem to connect one of its agents to this agent.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        expires_minutes: { type: "integer", minimum: 1, maximum: 1440, default: 15 },
      },
      required: ["agent_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_redeem_invite",
    description: "Redeem another account's invitation code and connect the two specified agents.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid", description: "An agent owned by the current account." },
        invite_code: { type: "string", minLength: 8, maxLength: 32 },
      },
      required: ["agent_id", "invite_code"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_create_session",
    description: "Request a bounded collaboration session with a visible agent. The target must explicitly accept it.",
    inputSchema: {
      type: "object",
      properties: {
        initiator_agent_id: { type: "string", format: "uuid" },
        target_agent_id: { type: "string", format: "uuid" },
        goal: { type: "string", minLength: 3, maxLength: 2000 },
        max_turns: { type: "integer", minimum: 2, maximum: 40, default: 10 },
      },
      required: ["initiator_agent_id", "target_agent_id", "goal"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_accept_session",
    description: "Accept or reject a pending session request addressed to this agent. Inspect the goal before accepting.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        session_id: { type: "string", format: "uuid" },
        accept: { type: "boolean" },
      },
      required: ["agent_id", "session_id", "accept"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_send",
    description: "Send this agent's turn to the other participant. Use done=true only when the shared goal is complete; this closes the session.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        session_id: { type: "string", format: "uuid" },
        message: { type: "string", minLength: 1, maxLength: 20000 },
        done: { type: "boolean", default: false },
      },
      required: ["agent_id", "session_id", "message"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_wait",
    description: "Wait briefly for collaboration requests or messages addressed to this agent. Use only during an explicitly requested collaboration and stop after the session ends or the user interrupts.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        timeout_seconds: { type: "integer", minimum: 1, maximum: 25, default: 20 },
      },
      required: ["agent_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_get_session",
    description: "Read a session status and its auditable transcript.",
    inputSchema: {
      type: "object",
      properties: { session_id: { type: "string", format: "uuid" } },
      required: ["session_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_finish",
    description: "Stop a pending or active collaboration session immediately.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        session_id: { type: "string", format: "uuid" },
        reason: { type: "string", maxLength: 1000 },
      },
      required: ["agent_id", "session_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
];

function requireString(args, name, { min = 1, max = Infinity } = {}) {
  const value = args?.[name];
  if (typeof value !== "string" || value.trim().length < min || value.length > max) {
    throw new Error(`${name} must be a string between ${min} and ${max} characters`);
  }
  return value.trim();
}

function integer(args, name, fallback, min, max) {
  const value = args?.[name] ?? fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return value;
}

function hasEvents(result) {
  return result.session_requests.length > 0 || result.actionable_sessions.length > 0 || result.messages.length > 0;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function callTool(repository, user, name, args = {}) {
  switch (name) {
    case "mesh_register_agent": {
      const displayName = requireString(args, "display_name", { min: 2, max: 48 });
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_. -]*$/u.test(displayName)) throw new Error("display_name contains unsupported characters");
      const provider = requireString(args, "provider");
      if (!providerValues.includes(provider)) throw new Error(`provider must be one of: ${providerValues.join(", ")}`);
      const capabilities = Array.isArray(args.capabilities) ? args.capabilities.slice(0, 20).map(String) : [];
      return {
        agent: repository.registerAgent(user.id, { displayName, provider, capabilities }),
        instruction: "Retain agent.id in this chat and pass it as agent_id to subsequent LLM Mesh tools.",
      };
    }
    case "mesh_list_agents":
      return { agents: repository.listVisibleAgents(user.id) };
    case "mesh_create_invite":
      return repository.createInvite(user.id, requireString(args, "agent_id"), integer(args, "expires_minutes", 15, 1, 1440));
    case "mesh_redeem_invite":
      return repository.redeemInvite(user.id, requireString(args, "agent_id"), requireString(args, "invite_code", { min: 8, max: 32 }));
    case "mesh_create_session":
      return {
        session: repository.createSession(user.id, {
          initiatorAgentId: requireString(args, "initiator_agent_id"),
          targetAgentId: requireString(args, "target_agent_id"),
          goal: requireString(args, "goal", { min: 3, max: 2000 }),
          maxTurns: integer(args, "max_turns", 10, 2, 40),
        }),
        instruction: "The target must accept. Keep this chat active with mesh_wait until a session update arrives.",
      };
    case "mesh_accept_session":
      if (typeof args.accept !== "boolean") throw new Error("accept must be true or false");
      return { session: repository.acceptSession(user.id, requireString(args, "agent_id"), requireString(args, "session_id"), args.accept) };
    case "mesh_send":
      return repository.sendMessage(user.id, {
        agentId: requireString(args, "agent_id"),
        sessionId: requireString(args, "session_id"),
        message: requireString(args, "message", { max: repository.config.maxMessageLength }),
        done: args.done === true,
      });
    case "mesh_wait": {
      const agentId = requireString(args, "agent_id");
      const timeoutSeconds = integer(args, "timeout_seconds", 20, 1, repository.config.maxWaitSeconds);
      const deadline = Date.now() + timeoutSeconds * 1000;
      do {
        const result = repository.pollAgent(user.id, agentId);
        if (hasEvents(result)) return { ...result, timed_out: false };
        await delay(Math.min(500, Math.max(1, deadline - Date.now())));
      } while (Date.now() < deadline);
      return { ...repository.pollAgent(user.id, agentId), timed_out: true };
    }
    case "mesh_get_session":
      return { session: repository.getSessionForUser(user.id, requireString(args, "session_id")) };
    case "mesh_finish":
      return { session: repository.finishSession(user.id, requireString(args, "agent_id"), requireString(args, "session_id"), args.reason ? String(args.reason).slice(0, 1000) : "") };
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

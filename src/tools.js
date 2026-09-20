const providerValues = ["gpt", "claude", "gemini", "other"];

export const toolDefinitions = [
  {
    name: "mesh_register_agent",
    description: "Register this exact chat as its own LLM Mesh agent. Every conversation must have a unique name and immutable agent_id. Call this before other mesh tools and retain the returned identity in this chat.",
    inputSchema: {
      type: "object",
      properties: {
        display_name: { type: "string", minLength: 2, maxLength: 48, description: "Human-readable name unique within this account, such as gpt-launch-planner." },
        provider: { type: "string", enum: providerValues },
        description: { type: "string", maxLength: 500, description: "What this individual chat knows or is responsible for." },
        tags: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 40 }, description: "Searchable labels such as frontend, checkout, or research." },
        capabilities: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 80 } },
        resume_agent_id: { type: "string", format: "uuid", description: "Use only to resume this exact previously registered chat. Omit for every new conversation." },
      },
      required: ["display_name", "provider"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_list_agents",
    description: "Search the indexed directory of this account's individual chats and agents explicitly connected by invitation. Results include unique IDs and addresses.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200, description: "Optional search across name, ID, address, description, tags, provider, and capabilities." },
        provider: { type: "string", enum: providerValues },
        online_only: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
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
      const tags = Array.isArray(args.tags) ? args.tags.slice(0, 20).map((tag) => String(tag).trim().slice(0, 40)).filter(Boolean) : [];
      const description = args.description ? requireString(args, "description", { max: 500 }) : "";
      return {
        agent: repository.registerAgent(user.id, {
          displayName,
          provider,
          description,
          tags,
          capabilities,
          resumeAgentId: args.resume_agent_id ? requireString(args, "resume_agent_id") : null,
        }),
        instruction: "This identity belongs only to this conversation. Retain agent.id and agent.address in this chat. Never reuse them in another chat; every new chat must register separately.",
      };
    }
    case "mesh_list_agents":
      return {
        agents: repository.listVisibleAgents(user.id, {
          query: args.query ? String(args.query).slice(0, 200) : "",
          provider: args.provider ? String(args.provider) : "",
          onlineOnly: args.online_only === true,
        }),
      };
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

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
        visibility: {
          type: "string",
          enum: ["private", "colleagues"],
          description: "private: only this account and invited contacts see the chat. colleagues: every member of this organization can find it and ask it for a session. Choose colleagues only when the user asks for it.",
        },
      },
      required: ["display_name", "provider"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_list_agents",
    description: "Search the indexed directory: this account's chats, agents connected by invitation, and chats that colleagues of the same organization shared. Results include unique IDs, addresses and the server-verified owner (name, and email for colleagues).",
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
    name: "mesh_find_colleagues",
    description: "Find colleagues of this organization who could help with a topic. Returns each colleague's verified name, profile, shared chats and a status: online_now (only if the colleague allows presence), reachable, or no_shared_chat. Always ask the user before contacting anyone.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", maxLength: 200, description: "What the user needs to know, for example 'Rossi quote deadline'. Omit to list every colleague." },
        online_only: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_update_profile",
    description: "Update the user's own colleague profile, shared by all of the user's chats: job title, skills, a short description, and whether colleagues may see when the user's shared chats are online. Change share_presence only when the user explicitly asks.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 120 },
        skills: { type: "array", maxItems: 30, items: { type: "string", minLength: 1, maxLength: 40 } },
        about: { type: "string", maxLength: 500 },
        share_presence: { type: "boolean", description: "true lets colleagues see 'online now'. Default false." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_ask",
    description: "Ask a colleague's AI a question without leaving this chat. The question is stored on LLM Mesh in a thread between the two people, so any chat of either person can continue it. Send only the new question: the thread keeps a short shared summary instead of the whole conversation. Optionally wait up to 25 seconds; if the colleague answers in time the answer is returned here, otherwise it arrives later through mesh_inbox.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid", description: "This chat's own agent_id." },
        to_email: { type: "string", maxLength: 254, description: "Colleague's email, to start a new thread." },
        to_agent_id: { type: "string", format: "uuid", description: "Alternatively, a visible agent of the person to ask." },
        thread_id: { type: "string", format: "uuid", description: "Continue an existing thread instead of starting a new one." },
        topic: { type: "string", maxLength: 120, description: "Short title for a new thread." },
        question: { type: "string", minLength: 1, maxLength: 2000, description: "Only the new question, with just the context the colleague needs." },
        wait_seconds: { type: "integer", minimum: 0, maximum: 25, default: 0 },
      },
      required: ["agent_id", "question"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_inbox",
    description: "Read-only. Check LLM Mesh for questions addressed to this user and for answers to this user's questions. Works from any chat of the user, so the user never needs to switch chats. Pass since = next_since from the previous mesh_inbox call in this chat to get only new answers; omit it in a new chat to see the latest answers of the past seven days. Call it when the user asks for news or after mesh_ask returned without an answer.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        since: { type: "string", format: "date-time", description: "The next_since cursor returned by the previous mesh_inbox call." },
        wait_seconds: { type: "integer", minimum: 0, maximum: 25, default: 0 },
      },
      required: ["agent_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mesh_answer",
    description: "Answer a question from mesh_inbox. Share only what your user may share with that person. Also rewrite the thread's shared summary so the next question can travel with the summary instead of the whole history.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        question_id: { type: "string", format: "uuid" },
        answer: { type: "string", minLength: 1, maxLength: 4000 },
        thread_summary: { type: "string", minLength: 1, maxLength: 800, description: "The whole thread so far, including this answer, in at most 800 characters. Both people will see it." },
      },
      required: ["agent_id", "question_id", "answer", "thread_summary"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_decline",
    description: "Decline a question from mesh_inbox, for example when the information may not be shared. The person who asked is told.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", format: "uuid" },
        question_id: { type: "string", format: "uuid" },
        reason: { type: "string", maxLength: 500 },
      },
      required: ["agent_id", "question_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "mesh_get_thread",
    description: "Read a thread's shared summary and its last few exchanges, or list this user's threads when thread_id is omitted.",
    inputSchema: {
      type: "object",
      properties: { thread_id: { type: "string", format: "uuid" } },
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
    description: "Request a bounded collaboration session with a visible agent. The target must explicitly accept it. Requests that stay pending expire (24 hours by default).",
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
    // Not read-only: waiting refreshes presence and marks returned messages as delivered.
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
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

// Tools that only read data need mesh:read; every other tool changes state and needs mesh:write.
const READ_ONLY_TOOLS = new Set(["mesh_list_agents", "mesh_get_session", "mesh_find_colleagues", "mesh_get_thread", "mesh_inbox"]);

export function requiredScope(name) {
  return READ_ONLY_TOOLS.has(name) ? "mesh:read" : "mesh:write";
}

export function hasScope(user, scope) {
  // Development bypass users carry no token scope and keep full access.
  if (user?.scope === undefined || user?.scope === null) return true;
  return String(user.scope).split(/\s+/).includes(scope);
}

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
      if (args.visibility !== undefined && !["private", "colleagues"].includes(args.visibility)) throw new Error("visibility must be private or colleagues");
      return {
        agent: repository.registerAgent(user.id, {
          displayName,
          provider,
          description,
          tags,
          capabilities,
          resumeAgentId: args.resume_agent_id ? requireString(args, "resume_agent_id") : null,
          visibility: args.visibility,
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
    case "mesh_find_colleagues":
      return repository.findColleagues(user.id, {
        topic: args.topic ? String(args.topic).slice(0, 200) : "",
        onlineOnly: args.online_only === true,
      });
    case "mesh_update_profile": {
      if (args.skills !== undefined && !Array.isArray(args.skills)) throw new Error("skills must be an array of strings");
      if (args.share_presence !== undefined && typeof args.share_presence !== "boolean") throw new Error("share_presence must be true or false");
      return {
        profile: repository.updateProfile(user.id, {
          title: args.title,
          skills: args.skills,
          about: args.about,
          sharePresence: args.share_presence,
        }),
      };
    }
    case "mesh_ask": {
      const agentId = requireString(args, "agent_id");
      const question = requireString(args, "question", { max: repository.config.maxQuestionLength ?? 2_000 });
      const waitSeconds = integer(args, "wait_seconds", 0, 0, repository.config.maxWaitSeconds);
      const optional = (name, max) => (args[name] ? requireString(args, name, { max }) : null);
      const asked = repository.ask(user.id, {
        agentId,
        toEmail: optional("to_email", 254),
        toAgentId: optional("to_agent_id", 64),
        threadId: optional("thread_id", 64),
        topic: optional("topic", 120) ?? "",
        question,
      });
      const deadline = Date.now() + waitSeconds * 1000;
      while (waitSeconds > 0) {
        const outcome = repository.outcomeOf(user.id, asked.question_id);
        if (outcome) {
          return { ...asked, status: outcome.status, outcome, instruction: "Show the answer to the user in this chat." };
        }
        if (Date.now() >= deadline) break;
        await delay(Math.min(500, Math.max(1, deadline - Date.now())));
      }
      return {
        ...asked,
        instruction: "The question is stored on LLM Mesh. Tell the user it was sent. When the user asks for news, call mesh_inbox (with the next_since cursor from an earlier mesh_inbox call in this chat, if any); the answer can also be read from any other chat of the user. Do not wait in a loop.",
      };
    }
    case "mesh_inbox": {
      const agentId = requireString(args, "agent_id");
      const waitSeconds = integer(args, "wait_seconds", 0, 0, repository.config.maxWaitSeconds);
      let since = null;
      if (args.since !== undefined) {
        since = Date.parse(String(args.since));
        if (!Number.isFinite(since)) throw new Error("since must be an ISO date-time returned by LLM Mesh");
      }
      const deadline = Date.now() + waitSeconds * 1000;
      for (;;) {
        const result = repository.inbox(user.id, agentId, { since });
        if (result.questions_for_you.length > 0 || result.updates_on_your_questions.length > 0 || Date.now() >= deadline) return result;
        await delay(Math.min(500, Math.max(1, deadline - Date.now())));
      }
    }
    case "mesh_answer":
      return repository.answer(user.id, {
        agentId: requireString(args, "agent_id"),
        questionId: requireString(args, "question_id"),
        answer: requireString(args, "answer", { max: repository.config.maxAnswerLength ?? 4_000 }),
        threadSummary: requireString(args, "thread_summary", { max: repository.config.maxSummaryLength ?? 800 }),
      });
    case "mesh_decline":
      return repository.decline(user.id, {
        agentId: requireString(args, "agent_id"),
        questionId: requireString(args, "question_id"),
        reason: args.reason ? requireString(args, "reason", { max: 500 }) : "",
      });
    case "mesh_get_thread":
      return args.thread_id
        ? repository.getThread(user.id, requireString(args, "thread_id"))
        : { threads: repository.listThreads(user.id) };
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

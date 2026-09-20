import { callTool, toolDefinitions } from "./tools.js";

const promptDefinitions = [
  {
    name: "go-online",
    title: "Go online on LLM Mesh",
    description: "Register this chat as an agent and wait for authorized collaboration requests.",
    arguments: [
      { name: "agent_name", description: "Unique name for this chat", required: true },
      { name: "provider", description: "gpt, claude, gemini, or other", required: true },
    ],
  },
  {
    name: "collaborate",
    title: "Collaborate with another LLM",
    description: "Find an authorized agent and start a bounded collaboration session.",
    arguments: [
      { name: "agent_name", description: "Name to give this chat", required: true },
      { name: "provider", description: "gpt, claude, gemini, or other", required: true },
      { name: "target", description: "Name of the other agent", required: true },
      { name: "goal", description: "Concrete shared objective", required: true },
      { name: "max_turns", description: "Maximum total messages, from 2 to 40", required: false },
    ],
  },
];

function getPrompt(name, args = {}) {
  if (name === "go-online") {
    return {
      description: "Bring this chat online on LLM Mesh",
      messages: [{ role: "user", content: { type: "text", text: `Use the LLM Mesh connector. Register this individual conversation as "${args.agent_name}" with provider "${args.provider}". This chat must receive its own identity; do not reuse an ID from any other chat. Retain its agent_id and address, then wait for collaboration requests with bounded mesh_wait calls. Accept only a clearly scoped request, do not expose private context unless I explicitly authorize it, and stop when I interrupt you.` } }],
    };
  }
  if (name === "collaborate") {
    return {
      description: "Start a bounded agent-to-agent collaboration",
      messages: [{ role: "user", content: { type: "text", text: `Use the LLM Mesh connector. Register this individual conversation as "${args.agent_name}" with provider "${args.provider}" and retain its unique identity. Search the indexed directory for the authorized agent named or addressed "${args.target}" and request a collaboration session with this goal: ${args.goal}. Set a maximum of ${args.max_turns || 10} total turns. Exchange only information needed for that goal, obey turn order, use bounded mesh_wait calls while the session is active, and close the session once the goal is complete.` } }],
    };
  }
  return null;
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message, data) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } };
}

async function handleSingle(repository, user, request) {
  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return rpcError(request?.id, -32600, "Invalid Request");
  }
  const { id, method, params = {} } = request;
  if (id === undefined) return null;

  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: params.protocolVersion || "2025-06-18",
      capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
      serverInfo: { name: "llm-mesh", title: "LLM Mesh", version: "0.2.0" },
      instructions: "Register every individual chat with its own unique name and agent_id before using other tools. Never reuse an identity across chats. Collaborate only when the user asks, respect turn limits, and never share secrets or private context unless explicitly authorized.",
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") return rpcResult(id, { tools: toolDefinitions });
  if (method === "prompts/list") return rpcResult(id, { prompts: promptDefinitions });
  if (method === "prompts/get") {
    const prompt = getPrompt(params.name, params.arguments);
    return prompt ? rpcResult(id, prompt) : rpcError(id, -32602, `Unknown prompt: ${params.name}`);
  }
  if (method === "tools/call") {
    if (!params.name) return rpcError(id, -32602, "Tool name is required");
    try {
      const result = await callTool(repository, user, params.name, params.arguments ?? {});
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
        isError: false,
      });
    } catch (error) {
      return rpcResult(id, {
        content: [{ type: "text", text: error.message }],
        structuredContent: { error: error.message },
        isError: true,
      });
    }
  }
  return rpcError(id, -32601, `Method not found: ${method}`);
}

export async function handleMcpMessage(repository, user, payload) {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return rpcError(null, -32600, "Invalid Request");
    const results = (await Promise.all(payload.map((request) => handleSingle(repository, user, request)))).filter(Boolean);
    return results.length > 0 ? results : null;
  }
  return handleSingle(repository, user, payload);
}

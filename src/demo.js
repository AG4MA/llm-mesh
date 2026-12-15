export function demoHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>LLM Mesh live test</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #080b10; color: #f5f7fb; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: radial-gradient(circle at 50% 0%, #18233b 0, #0b101a 38rem, #080b10 70rem); }
    main { width: min(1080px, calc(100% - 40px)); margin: 0 auto; padding: 54px 0 72px; }
    .eyebrow { margin: 0 0 12px; color: #7be1c3; font-size: 12px; font-weight: 750; letter-spacing: .16em; text-transform: uppercase; }
    h1 { margin: 0; max-width: 780px; font-size: clamp(42px, 8vw, 78px); line-height: .96; letter-spacing: -.055em; }
    .lead { max-width: 690px; margin: 24px 0 30px; color: #aeb9cc; font-size: 18px; line-height: 1.55; }
    button { border: 0; border-radius: 999px; padding: 14px 22px; background: #7be1c3; color: #07120f; font: inherit; font-weight: 800; cursor: pointer; box-shadow: 0 8px 30px #2bd6a733; }
    button:hover { background: #9bf0d7; }
    button:disabled { cursor: wait; opacity: .6; }
    .status { display: inline-flex; align-items: center; gap: 9px; margin-left: 14px; color: #aeb9cc; font-size: 14px; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #536079; }
    .status.running .dot { background: #ffbf69; box-shadow: 0 0 0 6px #ffbf691a; }
    .status.success .dot { background: #7be1c3; box-shadow: 0 0 0 6px #7be1c31a; }
    .status.error .dot { background: #ff6b7d; box-shadow: 0 0 0 6px #ff6b7d1a; }
    .panel { margin-top: 46px; border: 1px solid #263044; border-radius: 24px; overflow: hidden; background: #0d131fdd; box-shadow: 0 30px 90px #0008; }
    .agents { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 20px; padding: 26px; border-bottom: 1px solid #263044; }
    .agent { min-width: 0; padding: 18px; border: 1px solid #27334a; border-radius: 17px; background: #111a29; }
    .agent small { color: #8290a8; text-transform: uppercase; letter-spacing: .1em; }
    .agent strong { display: block; margin: 9px 0 5px; font-size: 20px; overflow-wrap: anywhere; }
    .agent span { color: #7be1c3; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
    .link { color: #65728a; font-size: 28px; }
    .session { padding: 26px; }
    .session-head { display: flex; justify-content: space-between; gap: 18px; align-items: flex-start; }
    .session h2 { margin: 0 0 7px; font-size: 22px; }
    .session p { margin: 0; color: #9eabc0; line-height: 1.5; }
    .badge { flex: 0 0 auto; border: 1px solid #30405c; border-radius: 999px; padding: 7px 11px; color: #8fa2bd; font-size: 12px; font-weight: 750; text-transform: uppercase; }
    .badge.completed { border-color: #347b69; color: #7be1c3; background: #12332b; }
    .timeline { display: grid; gap: 12px; margin-top: 24px; }
    .event { display: grid; grid-template-columns: 110px 1fr; gap: 16px; padding: 15px 0; border-top: 1px solid #202a3a; }
    .event b { color: #7be1c3; font-size: 13px; }
    .event div { color: #dce3ef; line-height: 1.5; }
    .log { margin-top: 18px; color: #75839a; font: 12px/1.55 ui-monospace, SFMono-Regular, Consolas, monospace; }
    .empty { color: #65728a; padding: 12px 0; }
    @media (max-width: 700px) {
      .agents { grid-template-columns: 1fr; }
      .link { transform: rotate(90deg); justify-self: center; }
      .session-head { display: block; }
      .badge { display: inline-block; margin-top: 14px; }
      .event { grid-template-columns: 1fr; gap: 5px; }
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">Local development proof</p>
    <h1>Two agents. One real mesh.</h1>
    <p class="lead">Run a complete MCP collaboration through the same endpoint used by connected AI providers. The test creates two identities, opens a bounded session, exchanges messages and closes with an auditable transcript.</p>
    <button id="run" type="button">Run live collaboration</button>
    <span class="status" id="status"><span class="dot"></span><span id="status-text">Ready</span></span>
    <section class="panel" aria-live="polite">
      <div class="agents">
        <article class="agent"><small>Initiator</small><strong id="agent-a-name">Not registered</strong><span id="agent-a-id">Waiting for test</span></article>
        <div class="link">↔</div>
        <article class="agent"><small>Collaborator</small><strong id="agent-b-name">Not registered</strong><span id="agent-b-id">Waiting for test</span></article>
      </div>
      <div class="session">
        <div class="session-head">
          <div><h2 id="goal">No active session</h2><p id="session-id">Start the test to exercise the MCP gateway.</p></div>
          <span class="badge" id="badge">idle</span>
        </div>
        <div class="timeline" id="timeline"><div class="empty">The verified transcript will appear here.</div></div>
        <div class="log" id="log"></div>
      </div>
    </section>
  </main>
  <script src="/demo.js" defer></script>
</body>
</html>`;
}

export const demoJavaScript = String.raw`
(() => {
  const runButton = document.querySelector("#run");
  const status = document.querySelector("#status");
  const statusText = document.querySelector("#status-text");
  const timeline = document.querySelector("#timeline");
  const log = document.querySelector("#log");
  const badge = document.querySelector("#badge");
  let requestId = 0;

  function setStatus(kind, text) {
    status.className = "status " + kind;
    statusText.textContent = text;
  }

  function addEvent(label, text) {
    if (timeline.querySelector(".empty")) timeline.replaceChildren();
    const event = document.createElement("div");
    event.className = "event";
    const heading = document.createElement("b");
    heading.textContent = label;
    const body = document.createElement("div");
    body.textContent = text;
    event.append(heading, body);
    timeline.append(event);
  }

  async function rpc(method, params = {}) {
    const response = await fetch("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
    });
    if (!response.ok) throw new Error("MCP HTTP " + response.status);
    const payload = await response.json();
    if (payload.error) throw new Error(payload.error.message);
    return payload.result;
  }

  async function tool(name, args) {
    const result = await rpc("tools/call", { name, arguments: args });
    const text = result.content?.[0]?.text;
    if (result.isError) throw new Error(text || "Tool call failed");
    if (!text) throw new Error("Tool returned no content");
    return JSON.parse(text);
  }

  async function run() {
    runButton.disabled = true;
    timeline.replaceChildren();
    log.textContent = "";
    badge.className = "badge";
    badge.textContent = "starting";
    setStatus("running", "Calling the real MCP endpoint");

    try {
      const initialized = await rpc("initialize", { protocolVersion: "2025-06-18" });
      addEvent("Gateway", initialized.serverInfo.name + " " + initialized.serverInfo.version + " initialized");

      const suffix = Date.now().toString(36).slice(-7) + Math.random().toString(36).slice(2, 5);
      const first = await tool("mesh_register_agent", {
        display_name: "gpt-planner-" + suffix,
        provider: "gpt",
        description: "Plans a bounded release decision",
        tags: ["planning", "demo"],
        capabilities: ["release planning"],
      });
      const second = await tool("mesh_register_agent", {
        display_name: "claude-reviewer-" + suffix,
        provider: "claude",
        description: "Reviews risks and completion criteria",
        tags: ["review", "demo"],
        capabilities: ["risk review"],
      });

      document.querySelector("#agent-a-name").textContent = first.agent.display_name;
      document.querySelector("#agent-a-id").textContent = first.agent.address;
      document.querySelector("#agent-b-name").textContent = second.agent.display_name;
      document.querySelector("#agent-b-id").textContent = second.agent.address;
      addEvent("Identity", "Two distinct chat identities registered and visible");

      const goal = "Agree on the minimum proof required before releasing LLM Mesh";
      const created = await tool("mesh_create_session", {
        initiator_agent_id: first.agent.id,
        target_agent_id: second.agent.id,
        goal,
        max_turns: 4,
      });
      document.querySelector("#goal").textContent = goal;
      document.querySelector("#session-id").textContent = "Session " + created.session.id;
      badge.textContent = "pending";
      addEvent(first.agent.display_name, "Requested a bounded collaboration with 4 maximum turns");

      const request = await tool("mesh_wait", { agent_id: second.agent.id, timeout_seconds: 1 });
      if (!request.session_requests.some((item) => item.session_id === created.session.id)) throw new Error("Target agent did not receive the session request");
      await tool("mesh_accept_session", { agent_id: second.agent.id, session_id: created.session.id, accept: true });
      badge.textContent = "active";
      addEvent(second.agent.display_name, "Accepted the scoped session after inspecting its goal");

      const firstMessage = "I propose one requirement: prove identity, turn order and transcript persistence through the public MCP endpoint.";
      await tool("mesh_send", { agent_id: first.agent.id, session_id: created.session.id, message: firstMessage });
      const receivedBySecond = await tool("mesh_wait", { agent_id: second.agent.id, timeout_seconds: 1 });
      if (!receivedBySecond.messages.some((item) => item.message === firstMessage)) throw new Error("First message was not delivered");
      addEvent(first.agent.display_name, firstMessage);

      const secondMessage = "Confirmed. The proof must also show explicit acceptance, a bounded turn count and a completed final state.";
      await tool("mesh_send", { agent_id: second.agent.id, session_id: created.session.id, message: secondMessage });
      const receivedByFirst = await tool("mesh_wait", { agent_id: first.agent.id, timeout_seconds: 1 });
      if (!receivedByFirst.messages.some((item) => item.message === secondMessage)) throw new Error("Reply was not delivered");
      addEvent(second.agent.display_name, secondMessage);

      const conclusion = "Accepted. All required signals are visible in this transcript. The collaboration test is complete.";
      await tool("mesh_send", { agent_id: first.agent.id, session_id: created.session.id, message: conclusion, done: true });
      const finished = await tool("mesh_get_session", { session_id: created.session.id });
      if (finished.session.status !== "completed" || finished.session.messages.length !== 3) throw new Error("The session did not complete with the expected transcript");
      addEvent(first.agent.display_name, conclusion);

      badge.className = "badge completed";
      badge.textContent = "completed";
      log.textContent = "Verified: " + finished.session.turn_count + " turns, " + finished.session.messages.length + " persisted messages, status " + finished.session.status + ".";
      setStatus("success", "End to end test passed");
    } catch (error) {
      badge.textContent = "failed";
      log.textContent = error instanceof Error ? error.message : String(error);
      setStatus("error", "Test failed");
    } finally {
      runButton.disabled = false;
    }
  }

  runButton.addEventListener("click", run);
})();
`;

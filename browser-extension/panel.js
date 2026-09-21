import { describeEvents, formatCapture, normalizeBaseUrl, permissionPattern, sanitizeCapture } from "./lib/core.js";
import { inspectSelectedElementExpression } from "./lib/inspect.js";

const tabId = chrome.devtools.inspectedWindow.tabId;
const panelKey = `meshPanel:${tabId}`;
const captureKey = `meshCapture:${tabId}`;
const state = { auth: null, panel: { agent: null, sessionId: null, target: null }, capture: null, agents: [], session: null };
const $ = (id) => document.getElementById(id);
let statusTimer;

function notify(text, error = false) {
  clearTimeout(statusTimer);
  $("status").textContent = text;
  $("status").className = `visible${error ? " error" : ""}`;
  statusTimer = setTimeout(() => { $("status").className = ""; }, 4500);
}

async function background(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || "Extension request failed.");
  return result;
}

async function savePanel() {
  await chrome.storage.session.set({ [panelKey]: state.panel });
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy && label) {
    button.dataset.previousLabel = button.textContent;
    button.textContent = label;
  } else if (!busy && button.dataset.previousLabel) {
    button.textContent = button.dataset.previousLabel;
    delete button.dataset.previousLabel;
  }
}

function renderConnection() {
  const connected = Boolean(state.auth);
  $("connectionBadge").textContent = connected ? (state.auth.mode === "bypass" ? "Connesso · DEV" : "Connesso · OAuth") : "Disconnesso";
  $("connectionBadge").className = `badge ${connected ? "online" : "offline"}`;
  $("disconnectButton").disabled = !connected;
}

function renderIdentity() {
  $("agentAddress").textContent = state.panel.agent?.address || "non registrata";
  $("registerButton").textContent = state.panel.agent ? "Riprendi identità" : "Registra agente browser";
  if (state.panel.agent && !$("agentName").value) $("agentName").value = state.panel.agent.display_name;
}

function renderCapture() {
  const formatted = formatCapture(state.capture);
  $("capturePreview").textContent = formatted || "Tasto destro sulla pagina → “Invia contesto a LLM Mesh”, oppure acquisisci l’elemento selezionato in Elements.";
  $("capturePreview").className = `preview${formatted ? "" : " empty"}`;
  $("captureTime").textContent = state.capture?.capturedAt ? new Date(state.capture.capturedAt).toLocaleTimeString() : "";
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function renderAgents() {
  const container = $("agents");
  container.replaceChildren();
  const visible = state.agents.filter((agent) => agent.id !== state.panel.agent?.id);
  if (!visible.length) return container.append(node("p", "muted", "Nessun altro agente visibile."));
  for (const agent of visible) {
    const row = node("div", `agent${state.panel.target?.id === agent.id ? " selected" : ""}`);
    const info = node("div");
    info.append(node("strong", "", agent.display_name), node("p", "muted", `${agent.provider} · ${agent.online ? "online" : "offline"} · ${agent.address}`));
    if (agent.description) info.append(node("p", "", agent.description));
    const select = node("button", state.panel.target?.id === agent.id ? "primary" : "", state.panel.target?.id === agent.id ? "Selezionato" : "Scegli");
    select.addEventListener("click", async () => {
      state.panel.target = agent;
      await savePanel();
      renderAgents();
      renderTarget();
    });
    row.append(info, select);
    container.append(row);
  }
}

function renderTarget() {
  $("targetSummary").textContent = state.panel.target
    ? `${state.panel.target.display_name} · ${state.panel.target.provider} · ${state.panel.target.address}`
    : "Nessuna chat selezionata";
}

function renderRequests(events) {
  const container = $("requests");
  container.replaceChildren();
  for (const event of events.filter((item) => item.type === "request")) {
    const row = node("div", "request");
    const info = node("div");
    info.append(node("strong", "", "Richiesta di collaborazione"), node("p", "", event.text));
    const controls = node("div", "actions");
    for (const [label, accept] of [["Accetta", true], ["Rifiuta", false]]) {
      const button = node("button", accept ? "primary" : "quiet", label);
      button.addEventListener("click", () => acceptSession(event.sessionId, accept));
      controls.append(button);
    }
    row.append(info, controls);
    container.append(row);
  }
}

function renderTranscript() {
  const container = $("transcript");
  container.replaceChildren();
  const session = state.session;
  if (!session) return container.append(node("p", "muted", state.panel.sessionId ? "Aggiorna la sessione per vedere il transcript." : "Il transcript apparirà qui."));
  container.append(node("p", "muted", `${session.status} · ${session.turn_count}/${session.max_turns} turni · ${session.goal}`));
  for (const message of session.messages || []) {
    const own = message.from_agent_id === state.panel.agent?.id;
    const item = node("div", `message${own ? " own" : ""}`);
    item.append(node("small", "", own ? "Browser DevTools" : message.from_agent_name || "Altro agente"), node("p", "", message.message));
    container.append(item);
  }
  container.scrollTop = container.scrollHeight;
}

async function initialize() {
  const [{ settings, auth }, stored] = await Promise.all([
    background({ type: "GET_SETTINGS" }),
    chrome.storage.session.get([panelKey, captureKey]),
  ]);
  $("baseUrl").value = settings.baseUrl;
  $("agentName").value = `browser-tab-${tabId}`;
  state.auth = auth;
  state.panel = stored[panelKey] || state.panel;
  state.capture = stored[captureKey] || null;
  renderConnection(); renderIdentity(); renderCapture(); renderTarget(); renderTranscript();
  if (state.auth && state.panel.agent) await refreshAgents().catch((error) => notify(error.message, true));
}

async function connect() {
  const button = $("connectButton");
  setBusy(button, true, "Connessione…");
  try {
    const baseUrl = normalizeBaseUrl($("baseUrl").value);
    const granted = await chrome.permissions.request({ origins: [permissionPattern(baseUrl)] });
    if (!granted) throw new Error("Permesso di rete non concesso per il gateway.");
    await background({ type: "SET_SETTINGS", settings: { baseUrl } });
    state.auth = (await background({ type: "CONNECT" })).auth;
    renderConnection();
    notify("Gateway connesso.");
    if (state.panel.agent) await registerAgent();
  } catch (error) { notify(error.message, true); }
  finally { setBusy(button, false); }
}

async function registerAgent() {
  if (!state.auth) throw new Error("Connetti prima il gateway.");
  const button = $("registerButton");
  setBusy(button, true, "Registrazione…");
  try {
    const args = {
      display_name: $("agentName").value.trim(),
      provider: "other",
      description: $("agentDescription").value.trim(),
      tags: ["browser", "devtools"],
      capabilities: ["page-context", "selected-element", "manual-debugging"],
      ...(state.panel.agent ? { resume_agent_id: state.panel.agent.id } : {}),
    };
    const result = await background({ type: "MCP_CALL", name: "mesh_register_agent", args });
    state.panel.agent = result.result.agent;
    await savePanel();
    renderIdentity();
    await refreshAgents();
    notify(`Agente ${state.panel.agent.address} online.`);
  } finally { setBusy(button, false); }
}

async function refreshAgents() {
  if (!state.panel.agent) throw new Error("Registra prima l’agente browser.");
  const result = await background({ type: "MCP_CALL", name: "mesh_list_agents", args: { query: $("agentSearch").value.trim() } });
  state.agents = result.result.agents;
  renderAgents();
}

async function captureElement() {
  const capture = await new Promise((resolve, reject) => {
    chrome.devtools.inspectedWindow.eval(inspectSelectedElementExpression, (result, exception) => exception ? reject(new Error(exception.description || "Cannot inspect the selected element.")) : resolve(result));
  });
  state.capture = sanitizeCapture(capture);
  await chrome.storage.session.set({ [captureKey]: state.capture });
  renderCapture();
  notify("Contesto della pagina acquisito.");
}

async function createSession() {
  if (!state.panel.agent) throw new Error("Registra prima l’agente browser.");
  if (!state.panel.target) throw new Error("Seleziona la chat con cui collaborare.");
  const result = await background({ type: "MCP_CALL", name: "mesh_create_session", args: {
    initiator_agent_id: state.panel.agent.id,
    target_agent_id: state.panel.target.id,
    goal: $("goal").value.trim(),
    max_turns: Number($("maxTurns").value),
  } });
  state.panel.sessionId = result.result.session.id;
  state.session = result.result.session;
  await savePanel();
  renderTranscript();
  notify("Richiesta inviata. La chat deve accettarla con mesh_wait.");
}

async function waitForEvents() {
  if (!state.panel.agent) throw new Error("Registra prima l’agente browser.");
  const button = $("waitButton");
  setBusy(button, true, "In attesa…");
  try {
    const result = await background({ type: "MCP_CALL", name: "mesh_wait", args: { agent_id: state.panel.agent.id, timeout_seconds: 20 } });
    const events = describeEvents(result.result);
    renderRequests(events);
    const relevant = events.find((event) => event.sessionId === state.panel.sessionId) || events.find((event) => event.type !== "request");
    if (relevant && !state.panel.sessionId) { state.panel.sessionId = relevant.sessionId; await savePanel(); }
    if (state.panel.sessionId) await refreshSession();
    notify(events.length ? `${events.length} evento/i ricevuti.` : "Nessun evento nei 20 secondi.");
  } finally { setBusy(button, false); }
}

async function acceptSession(sessionId, accept) {
  const result = await background({ type: "MCP_CALL", name: "mesh_accept_session", args: { agent_id: state.panel.agent.id, session_id: sessionId, accept } });
  state.panel.sessionId = result.result.session.id;
  state.session = result.result.session;
  await savePanel();
  renderRequests([]); renderTranscript();
  notify(accept ? "Sessione accettata." : "Sessione rifiutata.");
}

async function refreshSession() {
  if (!state.panel.sessionId) throw new Error("Nessuna sessione selezionata.");
  const result = await background({ type: "MCP_CALL", name: "mesh_get_session", args: { session_id: state.panel.sessionId } });
  state.session = result.result.session;
  renderTranscript();
}

async function sendMessage() {
  if (!state.panel.agent || !state.panel.sessionId) throw new Error("Apri o accetta prima una sessione.");
  const parts = [];
  if ($("message").value.trim()) parts.push($("message").value.trim());
  if ($("includeCapture").checked && state.capture) parts.push(formatCapture(state.capture));
  if (!parts.length) throw new Error("Scrivi un messaggio o acquisisci un contesto.");
  const content = parts.join("\n\n");
  if (content.length > 20_000) throw new Error("Messaggio e contesto superano 20.000 caratteri. Riduci il testo o disattiva il contesto.");
  await background({ type: "MCP_CALL", name: "mesh_send", args: { agent_id: state.panel.agent.id, session_id: state.panel.sessionId, message: content } });
  $("message").value = "";
  await refreshSession();
  notify("Turno inviato alla chat.");
}

async function finishSession() {
  if (!state.panel.agent || !state.panel.sessionId) throw new Error("Nessuna sessione da terminare.");
  const result = await background({ type: "MCP_CALL", name: "mesh_finish", args: { agent_id: state.panel.agent.id, session_id: state.panel.sessionId, reason: "Terminata manualmente da DevTools" } });
  state.session = result.result.session;
  renderTranscript();
  notify("Sessione terminata.");
}

function action(id, handler) {
  $(id).addEventListener("click", () => Promise.resolve(handler()).catch((error) => notify(error.message, true)));
}

action("connectButton", connect);
action("disconnectButton", async () => { await background({ type: "DISCONNECT" }); state.auth = null; renderConnection(); notify("Gateway disconnesso."); });
action("registerButton", registerAgent);
action("newIdentityButton", async () => { state.panel = { agent: null, sessionId: null, target: null }; state.session = null; await savePanel(); $("agentName").value = `browser-tab-${tabId}-${Date.now().toString().slice(-5)}`; renderIdentity(); renderTarget(); renderTranscript(); notify("Pronta una nuova identità per questa tab."); });
action("refreshAgentsButton", refreshAgents);
action("captureElementButton", captureElement);
action("clearCaptureButton", async () => { state.capture = null; await chrome.storage.session.remove(captureKey); renderCapture(); });
action("createSessionButton", createSession);
action("waitButton", waitForEvents);
action("refreshSessionButton", refreshSession);
action("sendButton", sendMessage);
action("finishButton", finishSession);
$("agentSearch").addEventListener("input", () => refreshAgents().catch(() => {}));
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "CAPTURE_UPDATED" && message.tabId === tabId) {
    state.capture = sanitizeCapture(message.capture);
    renderCapture();
    notify("Contesto ricevuto dal tasto destro.");
  }
});

initialize().catch((error) => notify(error.message, true));

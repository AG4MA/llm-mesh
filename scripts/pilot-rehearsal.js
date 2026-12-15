// Full local rehearsal of the company pilot with two fake colleagues.
//
//   npm run pilot-rehearsal
//
// It starts the real gateway on a random loopback port with OAuth on and the development bypass off,
// uses a throwaway database in the system temp folder, and walks through what two colleagues and the
// administrator will do. Nothing touches .env, data/ or any network beyond 127.0.0.1. Exit code 0 means
// every step passed.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { backupDatabase } from "../src/backup.js";
import { createApplication } from "../src/server.js";

const CALLBACK = "http://127.0.0.1/llm-mesh-pilot-callback";
let stepNumber = 0;

function say(text) {
  console.log(text);
}

async function step(title, action) {
  stepNumber += 1;
  try {
    const result = await action();
    say(`OK  ${String(stepNumber).padStart(2, "0")}. ${title}`);
    return result;
  } catch (error) {
    say(`ERR ${String(stepNumber).padStart(2, "0")}. ${title}: ${error.message}`);
    throw error;
  }
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-pilot-"));
  const databasePath = path.join(directory, "mesh.db");
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const application = createApplication({
    databasePath,
    port,
    publicUrl: baseUrl,
    devBypassAuth: false,
    allowSignup: false,
    allowedRedirectUris: [CALLBACK],
  });
  await new Promise((resolve) => application.server.listen(port, "127.0.0.1", resolve));
  const { repository } = application;
  say(`Prova del pilota su ${baseUrl}, database temporaneo ${databasePath}`);
  say("");

  const mcp = async (token, name, args = {}) => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    if (response.status !== 200) return { httpStatus: response.status };
    const { result } = await response.json();
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };

  try {
    // Administrator side.
    const people = await step("L'amministratore crea due colleghi (come npm run team -- add)", () => {
      const created = {};
      for (const [key, email, name] of [["anna", "anna@prova.test", "Anna Prova"], ["bruno", "bruno@prova.test", "Bruno Prova"]]) {
        const password = randomBytes(18).toString("base64url");
        const user = repository.createUser(email, password, { displayName: name });
        repository.addMember(user.id);
        created[key] = { ...user, password };
      }
      check(repository.listMembers().length === 2, "expected two colleagues");
      return created;
    });

    const client = await step("Il connettore del provider si registra (registrazione dinamica OAuth)", async () => {
      const response = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Connettore di prova", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
      });
      check(response.status === 201, `registration returned ${response.status}`);
      return response.json();
    });

    await step("Un connettore di un altro provider viene rifiutato", async () => {
      const response = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Altro provider", redirect_uris: ["https://other.example/callback"], token_endpoint_auth_method: "none" }),
      });
      check(response.status === 400, `expected 400, got ${response.status}`);
    });

    const signIn = async (person, password) => {
      const verifier = randomBytes(48).toString("base64url");
      const fields = {
        client_id: client.client_id,
        redirect_uri: CALLBACK,
        response_type: "code",
        scope: "mesh:read mesh:write",
        state: randomBytes(8).toString("hex"),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      };
      const page = await fetch(`${baseUrl}/oauth/authorize?${new URLSearchParams(fields)}`);
      check(page.status === 200, `sign-in page returned ${page.status}`);
      const login = await fetch(`${baseUrl}/oauth/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...fields, email: person.email, password }),
        redirect: "manual",
      });
      if (login.status !== 302) return { status: login.status };
      const code = new URL(login.headers.get("location")).searchParams.get("code");
      const token = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", client_id: client.client_id, code, redirect_uri: CALLBACK, code_verifier: verifier }),
      }).then((response) => response.json());
      return { status: 302, ...token };
    };

    await step("Una password sbagliata non entra", async () => {
      const attempt = await signIn(people.anna, "password sbagliata");
      check(attempt.status === 400, `expected 400, got ${attempt.status}`);
    });

    const tokens = await step("Anna e Bruno fanno il login OAuth con PKCE dal loro connettore", async () => {
      const anna = await signIn(people.anna, people.anna.password);
      const bruno = await signIn(people.bruno, people.bruno.password);
      check(anna.access_token && bruno.access_token, "missing access token");
      return { anna, bruno };
    });

    // Colleague side, as their AI would call the tools.
    const annaChat = await step("La chat di Anna si registra e si condivide con i colleghi; Anna compila il profilo", async () => {
      const registered = await mcp(tokens.anna.access_token, "mesh_register_agent", { display_name: "anna-ufficio", provider: "claude", visibility: "colleagues" });
      check(registered.agent?.visibility === "colleagues", registered.error ?? "registration failed");
      const profile = await mcp(tokens.anna.access_token, "mesh_update_profile", { title: "Commerciale", skills: ["preventivi", "clienti"], share_presence: true });
      check(profile.profile?.share_presence === true, profile.error ?? "profile failed");
      return registered.agent;
    });

    const brunoChat = await step("La chat di tutti i giorni di Bruno si registra (privata)", async () => {
      const registered = await mcp(tokens.bruno.access_token, "mesh_register_agent", { display_name: "bruno-scrivania", provider: "claude" });
      check(registered.agent?.visibility === "private", registered.error ?? "registration failed");
      return registered.agent;
    });

    await step("Bruno chiede chi sa dei preventivi: la sua AI propone Anna (online now)", async () => {
      const found = await mcp(tokens.bruno.access_token, "mesh_find_colleagues", { topic: "preventivi" });
      check(found.colleagues?.[0]?.name === "Anna Prova" && found.colleagues[0].status === "online_now", JSON.stringify(found));
      say(`      suggerimento: ${found.suggestion}`);
    });

    const first = await step("Bruno chiede ad Anna senza lasciare la sua chat (mesh_ask)", async () => {
      const asked = await mcp(tokens.bruno.access_token, "mesh_ask", {
        agent_id: brunoChat.id, to_email: "anna@prova.test", topic: "Preventivo Rossi", question: "Quando scade il preventivo Rossi?",
      });
      check(asked.status === "waiting", asked.error ?? JSON.stringify(asked));
      return asked;
    });

    await step("Anna apre una chat nuova, trova la domanda con l'identità verificata e risponde", async () => {
      const newChat = await mcp(tokens.anna.access_token, "mesh_register_agent", { display_name: "anna-pomeriggio", provider: "claude" });
      const inbox = await mcp(tokens.anna.access_token, "mesh_inbox", { agent_id: newChat.agent.id });
      const question = inbox.questions_for_you?.[0];
      check(question?.from?.email === "bruno@prova.test", JSON.stringify(inbox));
      const answered = await mcp(tokens.anna.access_token, "mesh_answer", {
        agent_id: newChat.agent.id,
        question_id: question.question_id,
        answer: "Scade il 15 dicembre.",
        thread_summary: "Bruno ha chiesto la scadenza del preventivo Rossi: 15 dicembre.",
      });
      check(answered.status === "answered", answered.error ?? "answer failed");
    });

    const cursor = await step("Bruno, nella stessa chat, legge la risposta (mesh_inbox, sola lettura)", async () => {
      const inbox = await mcp(tokens.bruno.access_token, "mesh_inbox", { agent_id: brunoChat.id });
      const update = inbox.updates_on_your_questions?.[0];
      check(update?.answer === "Scade il 15 dicembre.", JSON.stringify(inbox));
      say(`      risposta: ${update.answer}  riassunto: ${update.thread_summary}`);
      return inbox.next_since;
    });

    await step("Domanda di seguito con risposta dentro lo stesso risultato (attesa breve)", async () => {
      const pending = mcp(tokens.bruno.access_token, "mesh_ask", {
        agent_id: brunoChat.id, thread_id: first.thread_id, question: "Include il trasporto?", wait_seconds: 10,
      });
      let question;
      for (let attempt = 0; attempt < 40 && !question; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        question = (await mcp(tokens.anna.access_token, "mesh_inbox", { agent_id: annaChat.id })).questions_for_you?.[0];
      }
      check(question?.thread_summary.includes("15 dicembre"), "the follow-up must travel with the summary");
      check(!JSON.stringify(question).includes("Scade il 15 dicembre."), "the follow-up must not carry the old answer");
      await mcp(tokens.anna.access_token, "mesh_answer", {
        agent_id: annaChat.id, question_id: question.question_id, answer: "Sì, trasporto incluso.",
        thread_summary: "Preventivo Rossi: scade il 15 dicembre, trasporto incluso.",
      });
      const result = await pending;
      check(result.status === "answered" && result.outcome.answer === "Sì, trasporto incluso.", JSON.stringify(result));
    });

    await step("Con il cursore next_since la chat di Bruno non rivede le risposte già lette", async () => {
      const inbox = await mcp(tokens.bruno.access_token, "mesh_inbox", { agent_id: brunoChat.id, since: cursor });
      check(inbox.updates_on_your_questions.every((entry) => entry.answer !== "Scade il 15 dicembre."), JSON.stringify(inbox));
    });

    await step("Tutti e due rileggono il filo: riassunto e ultimi scambi", async () => {
      const thread = await mcp(tokens.anna.access_token, "mesh_get_thread", { thread_id: first.thread_id });
      check(thread.thread?.summary === "Preventivo Rossi: scade il 15 dicembre, trasporto incluso.", JSON.stringify(thread));
      check(thread.recent_exchanges.length === 2, "expected two exchanges");
    });

    await step("Revoca: il refresh token di Bruno viene revocato e il suo accesso si chiude", async () => {
      const revoke = await fetch(`${baseUrl}/oauth/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: client.client_id, token: tokens.bruno.refresh_token }),
      });
      check(revoke.status === 200, `revoke returned ${revoke.status}`);
      const after = await mcp(tokens.bruno.access_token, "mesh_inbox", { agent_id: brunoChat.id });
      check(after.httpStatus === 401, `expected 401, got ${JSON.stringify(after)}`);
    });

    await step("L'amministratore disattiva Bruno (come npm run team -- disable): niente più login", async () => {
      const result = repository.disableUser(people.bruno.id);
      check(result.access_tokens >= 0, "disable failed");
      const attempt = await signIn(people.bruno, people.bruno.password);
      check(attempt.status === 400, `expected 400, got ${attempt.status}`);
      const found = await mcp(tokens.anna.access_token, "mesh_find_colleagues", {});
      check(found.colleagues.length === 0, "Bruno must disappear from the colleagues");
    });

    await step("Backup a caldo del database (come npm run backup) e verifica della copia", () => {
      const copy = backupDatabase(databasePath, path.join(directory, "backup", "mesh-copy.db"));
      const database = new DatabaseSync(copy.path, { readOnly: true });
      try {
        const questions = database.prepare("SELECT COUNT(*) AS n FROM questions").get().n;
        check(Number(questions) === 2, `expected 2 questions in the copy, got ${questions}`);
      } finally {
        database.close();
      }
      say(`      copia: ${copy.bytes} byte`);
    });

    say("");
    say(`PROVA COMPLETA OK: ${stepNumber} passi superati.`);
  } finally {
    await new Promise((resolve) => application.server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(() => {
  say("");
  say("PROVA INTERROTTA: vedi il passo segnato ERR.");
  process.exitCode = 1;
});

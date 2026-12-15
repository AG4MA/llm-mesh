// Manages the colleagues of this installation's organization.
//
//   npm run team -- add person@example.com --name "Full Name" [--admin]
//   npm run team -- remove person@example.com     (no longer a colleague; account stays)
//   npm run team -- disable person@example.com    (signs out everywhere, closes sessions)
//   npm run team -- list
import { getConfig } from "../src/config.js";
import { openDatabase } from "../src/database.js";
import { MeshRepository } from "../src/repository.js";
import { randomToken } from "../src/security.js";

const [command, email, ...rest] = process.argv.slice(2);

function option(name) {
  const index = rest.indexOf(name);
  return index === -1 ? undefined : rest[index + 1];
}

function usage() {
  console.error("Usage: npm run team -- add <email> --name \"Full Name\" [--admin] | remove <email> | disable <email> | list");
  process.exit(1);
}

if (!command || (command !== "list" && !email)) usage();

const config = getConfig();
const database = openDatabase(config.databasePath);
const repository = new MeshRepository(database, config);

function requireUser(address) {
  const user = repository.findUserByEmail(address);
  if (!user) throw new Error(`No LLM Mesh user with email ${address}`);
  return user;
}

try {
  if (command === "add") {
    const name = option("--name") ?? "";
    let user = repository.findUserByEmail(email);
    if (!user) {
      const generated = !process.env.LLM_MESH_NEW_USER_PASSWORD;
      const password = process.env.LLM_MESH_NEW_USER_PASSWORD || randomToken(18);
      user = repository.createUser(email, password, { displayName: name });
      console.log(`Created account ${user.email}`);
      if (generated) console.log(`Generated password (give it to the person once, then forget it): ${password}`);
    } else if (name) {
      repository.setDisplayName(user.id, name);
    }
    repository.addMember(user.id, rest.includes("--admin") ? "admin" : "member");
    console.log(`${user.email} is now a colleague${rest.includes("--admin") ? " (admin)" : ""}`);
  } else if (command === "remove") {
    const result = repository.removeMember(requireUser(email).id);
    console.log(`${email}: ${result.removed ? "removed from colleagues" : "was not a colleague"}, ${result.sessions_stopped} session(s) stopped`);
  } else if (command === "disable") {
    const result = repository.disableUser(requireUser(email).id);
    console.log(`${email}: disabled, ${result.access_tokens + result.refresh_tokens} token(s) revoked, ${result.sessions_stopped} session(s) stopped`);
  } else if (command === "list") {
    const members = repository.listMembers();
    if (members.length === 0) console.log("No colleagues yet.");
    for (const member of members) {
      console.log(`${member.email}\t${member.name ?? "-"}\t${member.role}${member.disabled ? "\tdisabled" : ""}`);
    }
  } else {
    usage();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  database.close();
}

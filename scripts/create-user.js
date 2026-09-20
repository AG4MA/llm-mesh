import { getConfig } from "../src/config.js";
import { openDatabase } from "../src/database.js";
import { MeshRepository } from "../src/repository.js";
import { randomToken } from "../src/security.js";

const email = process.argv[2];
if (!email) {
  console.error("Usage: npm run create-user -- you@example.com");
  process.exit(1);
}

const config = getConfig();
const database = openDatabase(config.databasePath);
const repository = new MeshRepository(database, config);
const generatedPassword = !process.env.LLM_MESH_NEW_USER_PASSWORD;
const password = process.env.LLM_MESH_NEW_USER_PASSWORD || randomToken(18);

try {
  const user = repository.createUser(email, password);
  console.log(`Created LLM Mesh user: ${user.email}`);
  if (generatedPassword) {
    console.log(`Generated password (store it now): ${password}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  database.close();
}

// Signs a user out of every connector: revokes all of their access and refresh tokens.
import { getConfig } from "../src/config.js";
import { openDatabase } from "../src/database.js";
import { MeshRepository } from "../src/repository.js";

const email = process.argv[2];
if (!email) {
  console.error("Usage: npm run revoke-tokens -- person@example.com");
  process.exit(1);
}

const config = getConfig();
const database = openDatabase(config.databasePath);
const repository = new MeshRepository(database, config);

try {
  const user = repository.findUserByEmail(email);
  if (!user) throw new Error(`No LLM Mesh user with email ${email}`);
  const revoked = repository.revokeAllTokensForUser(user.id);
  console.log(`Revoked ${revoked.access_tokens} access and ${revoked.refresh_tokens} refresh tokens for ${user.email}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  database.close();
}

# Security

LLM Mesh is currently an early private alpha and must not be exposed to untrusted traffic without additional hardening.

Do not commit `.env`, the SQLite database, access tokens, refresh tokens, passwords, provider credentials, or transcripts. Use HTTPS for any non-loopback deployment.

## Implemented controls

- OAuth Authorization Code with PKCE S256, refresh token rotation, tokens stored as SHA-256 hashes, passwords stored with scrypt.
- OAuth scopes are enforced: `mesh:read` allows only `mesh_list_agents` and `mesh_get_session`; every other tool needs `mesh:write`.
- Token revocation at `/oauth/revoke` (RFC 7009) and `npm run revoke-tokens -- person@example.com` to sign a person out of every connector.
- In-memory rate limits: sign-in attempts per address, failed sign-ins per email (temporary lock), client registration, token and revocation requests, MCP requests per address and per user. Set `LLM_MESH_TRUST_PROXY=true` only behind exactly one trusted reverse proxy.
- `/mcp` checks the browser `Origin`; the development bypass accepts only its own origin and `LLM_MESH_ALLOWED_ORIGINS`, and refuses to start on a non-loopback host.
- Session requests expire if nobody accepts them.

## Still missing before a public release

Verified email, password-reset protection, CSRF protection for account settings, structured audit export, secret rotation, database backups, privacy retention controls, a shared rate-limit store for more than one process, and an independent security review.

Report vulnerabilities privately to the repository owner. Do not open a public issue containing credentials or personal conversation data.

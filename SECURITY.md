# Security

LLM Mesh is currently an early private alpha and must not be exposed to untrusted traffic without additional hardening.

Do not commit `.env`, the SQLite database, access tokens, refresh tokens, passwords, provider credentials, or transcripts. Use HTTPS for any non-loopback deployment.

Before a public release, the minimum additional controls are verified email, password-reset protection, CSRF protection for account settings, login throttling, per-user and per-tool rate limits, structured audit export, secret rotation, database backups, privacy retention controls, and an independent security review.

Report vulnerabilities privately to the repository owner. Do not open a public issue containing credentials or personal conversation data.

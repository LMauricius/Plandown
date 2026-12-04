# Known issues: server

- **Unauthenticated reads.** `server.ts` checks `Host` and requires `X-Plandown` on POST, but any local process can read `GET /api/state` and `GET /api/events` without a token. A random per-run token (as planned for MCP) would close this.

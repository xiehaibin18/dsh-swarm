# dsh-swarm

Lightweight swarm orchestration bridge for **BeepSeek Harness (BSH)** / **DeepSeek Harness (DSH)**:

- **`packages/protocol`**: Shared Zod schemas and protocol types (`@herbin/dsh-swarm-protocol`).
- **`packages/plugin`**: External Cordis plugin (`dsh-swarm-plugin`) mounted inside a live BSH Host, exposing a `0600` Unix Domain Socket (`~/.dsh/swarm.sock` by default) with pure-memory ephemeral runs (`createFromData`), scoped `structured_output`, non-interactive approval/sandbox pinning, and per-tool-class resource lane throttling (`llm`, `io-light`, `search`, `exec-heavy`).
- **`packages/mcp`**: Thin Bun MCP stdio server (`js` persistent QuickJS-WASI REPL behind a clean `ReplEngine` seam + standalone `wait_for_event`).

See [DESIGN.md](DESIGN.md) for the full architecture and verified BSH integration details.

## Development

```sh
bun install
bun run typecheck
bun run test
bun run build:plugin
```

## MCP Configuration Example

```json
{
  "mcpServers": {
    "dsh_swarm": {
      "command": "bun",
      "args": ["/Users/herbin/Develop/dsh-swarm/packages/mcp/src/index.ts"],
      "env": {
        "DSH_SWARM_SOCKET": "/Users/herbin/.dsh/swarm.sock"
      }
    }
  }
}
```

---
'@mastra/hono': patch
---

Limit adapter build tasks to service dependencies so test-only MCP UI components do not enter Agent builds. Preserve the full dependency build for adapter tests.

# Repository guidance

Unless asked, don't inspect reference or modify examples.
Use the most-specific `AGENTS.md`; for package work, read `packages/<name>/AGENTS.md` first.

Turborepo pnpm workspace; packages use strict TypeScript; Vitest tests are colocated.
For schema-backed execution, put deterministic input/output constraints (shape, types, ranges, formats, cross-field invariants) in schemas, not `execute`. Keep runtime/external checks (authorization, existence, conflicts, API responses) in `execute`.
Use literal model names/IDs from `docs/src/plugins/remark-model-tokens/models.ts` in changesets/comments; placeholders are not replaced.

Use the narrowest package build/test/lint/typecheck; run unit/integration before E2E. Prefer targeted `pnpm --filter` or `pnpm turbo build --filter` commands; avoid root setup/build scripts unless needed. Fresh clone: `pnpm install`, then build relevant dependencies. Unresolved workspace imports usually mean dependencies need building; some integration tests need `pnpm i --ignore-workspace`.

Features/new packages need docs; follow `docs/AGENTS.md` and styleguides, then run `pnpm check` in `docs/`. After code changes, read `@.mastracode/commands/changeset.md`.

Architecture: `packages/core/src`; `mastra/` config/DI; `agent/`, `tools/`, `memory/`, `workflows/`, `storage/` are modular framework components.

Read applicable `@.claude/commands/`: `changeset`, `commit`, `gh-new-pr`, `gh-pr-comments`, `make-moves`.
Read `@.agents/skills/real-world-testing` before writing any test or fixing any bug.
Read applicable `@.claude/skills/`: `playground-msw-tests` (primary for playground/UI), `e2e-tests-studio` (secondary), `mastra-docs`, `react-best-practices`, `tailwind-v4`, `mastra-frontend`, `mastra-smoke-test`, `smoke-test`.

## 16 GB Mac 上的构建与提交

- 本地同一时间只运行一个构建、类型检查、类型感知 lint 或容器构建。Turbo 限定目标及必要依赖，并传 `--concurrency=1`。先用 `--dry=json` 看任务范围。运行 TypeScript 前，用目标包的 cwd 和绝对 tsconfig 路径执行 `tsc -p <absolute-tsconfig> --showConfig`，确认输入范围。
- 普通小提交走原有钩子。上游同步或大合并先用 `git diff --cached --name-only --no-renames` 核对规模。手工校验冲突解决和本地新增修改，包括 `git diff --cached --check`、涉及包的既有测试和生成文件。大批上游文件的完整检查交给 CI。本地完成上述检查后，可对这一次大批量提交使用 `HUSKY=0 git commit …`，并记录实际执行的验证。需要在本地运行少量文件的钩子时，用 `lint-staged --concurrent false`。
- 启动高负载任务前记录内存压力和 swap 基线，运行期间定期查看活动监视器或 `memory_pressure -Q`、`sysctl vm.swapusage`。压力变黄、swap 持续上涨，或进程内存上涨且长时间无进展时，立即中止本次命令及其子进程，缩小检查范围后再试。原生工具 `tsgolint` 的内存用量不受 Node 堆限制。
- 2026-11-30 复盘。16:00:51 的 `lint-staged` 备份对应一次 2,775 个暂存路径的上游合并。提交钩子按包调用 `oxlint --type-aware`，多个包可同时启动 `tsgolint`。16:04:51 macOS 因 `low-swap` 回收进程，16:04:58 记录 `tsgolint` 约 25 秒内唤醒 CPU 45,002 次，16:05:26 系统重启。现有日志能确认资源耗尽和异常 CPU 唤醒，未记录重启的直接触发方式。

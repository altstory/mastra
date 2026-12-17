# Repository guidance

Unless asked, don't inspect reference or modify examples.
Use the most-specific `AGENTS.md`; for package work, read `packages/<name>/AGENTS.md` first.

Turborepo pnpm workspace; packages use strict TypeScript; Vitest tests are colocated.
For schema-backed execution, put deterministic input/output constraints (shape, types, ranges, formats, cross-field invariants) in schemas, not `execute`. Keep runtime checks (authorization, existence, conflicts, API responses) in `execute`.
Use literal model IDs from `docs/src/plugins/remark-model-tokens/models.ts` in changesets/comments; placeholders are not replaced.

Use the narrowest build/test/lint/typecheck (`pnpm --filter`); run unit/integration before E2E; avoid root setup/build scripts. Vitest resolves workspace imports from source, so don't prebuild for tests. Suites in `vitest.dist-tests.json` test build output: build, then run with `MASTRA_TEST_DIST=1`. Some integration tests need `pnpm i --ignore-workspace`.

New features/packages need docs; follow `docs/AGENTS.md` and styleguides, then run `pnpm check` in `docs/`. After code changes, read `@.mastracode/commands/changeset.md`.

Architecture: `packages/core/src`; `mastra/` config/DI; `agent/`, `tools/`, `memory/`, `workflows/`, `storage/` are modular components.

Read applicable `@.claude/commands/`: `changeset`, `commit`, `gh-new-pr`, `gh-pr-comments`, `make-moves`.
Use conventional commits for commits and PR titles.
Read `@.agents/skills/real-world-testing` before writing tests or fixing bugs.
Read applicable `@.claude/skills/`: `playground-msw-tests` (primary for playground/UI), `e2e-tests-studio` (secondary), `mastra-docs`, `react-best-practices`, `tailwind-v4`, `mastra-frontend`, `mastra-smoke-test`, `smoke-test`.

## 16 GB Mac 上的构建与提交

- 本地同一时间只运行一个构建、类型检查、类型感知 lint 或容器构建。Turbo 限定目标及必要依赖，并传 `--concurrency=1`。先用 `--dry=json` 看任务范围。运行 TypeScript 前，用目标包的 cwd 和绝对 tsconfig 路径执行 `tsc -p <absolute-tsconfig> --showConfig`，确认输入范围。
- 普通小提交走原有钩子。上游同步或大合并先用 `git diff --cached --name-only --no-renames` 核对规模。手工校验冲突解决和本地新增修改，包括 `git diff --cached --check`、涉及包的既有测试和生成文件。大批上游文件的完整检查交给 CI。本地完成上述检查后，可对这一次大批量提交使用 `HUSKY=0 git commit …`，并记录实际执行的验证。需要在本地运行少量文件的钩子时，用 `lint-staged --concurrent false`。
- 启动高负载任务前记录内存压力和 swap 基线，运行期间定期查看活动监视器或 `memory_pressure -Q`、`sysctl vm.swapusage`。压力变黄、swap 持续上涨，或进程内存上涨且长时间无进展时，立即中止本次命令及其子进程，缩小检查范围后再试。原生工具 `tsgolint` 的内存用量不受 Node 堆限制。

## 数据库迁移交付

- 新增或修改应用业务表、字段、索引、约束或持久化数据时，同次改动必须在仓库根目录 `migrations/` 提供编号 SQL，并更新该目录 README 的目标库、执行顺序和验证方法。
- 参考 ace-backend 的人工审查、手动执行方式；不可仅在运行代码中留下 DDL。已有初始化/存储适配器兼容行为不因整理目录而擅自移除。
- 已发布增量不改写、不重用编号；手工执行的生产迁移也必须回补脚本，禁止提交连接凭据。

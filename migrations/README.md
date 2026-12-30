# Harness 数据库迁移

本目录管理 AltFlow 应用拥有的 PostgreSQL 表。Mastra 框架的对话、知识库、向量表仍由对应存储适配器管理；DuckDB 日志库不使用本目录脚本。

## 执行

使用 Harness 的状态库连接，选择 `ALTFLOW_STATE_DATABASE_SCHEMA` 指定的 schema（默认 `altflow_state`），再人工执行：

```sh
psql -X -v ON_ERROR_STOP=1 -v state_schema=altflow_state -f migrations/001_altflow_state.sql
```

通过标准 PostgreSQL 环境变量配置连接，勿将凭据写入脚本。脚本通过 state_schema 参数创建并选择目标 schema，默认 altflow_state；参数必须与运行配置一致。`001_altflow_state.sql` 是当前业务表基线，可重复执行，不删除现有数据。若文件台账使用独立 PostgreSQL 连接 `ALTFLOW_FILES_DATABASE_URL`，同样在该连接对应 schema 执行；本脚本不适用于 SQLite。

保留现有运行初始化以兼容本地 SQLite；生产升级先审查并执行 SQL，再部署。后续变更新增独立编号的增量 SQL 文件，不通过修改已执行的基线升级旧库。每次变更同时更新本目录、相应初始化和部署说明。

## 完整原文历史

`005_full_manuscript_history.sql` 用于文件台账所在的状态库。在 `001` 之后、部署本次 Harness 之前，运行 `psql -X -v ON_ERROR_STOP=1 -v state_schema=altflow_state -f migrations/005_full_manuscript_history.sql`。若配置了独立的 `ALTFLOW_FILES_DATABASE_URL`，在该连接对应 schema 执行。脚本校验原文列为无长度限制的 TEXT，不修改已有表和历史记录，可重复执行。

升级后，在测试会话中连续修改超过 64 KB 的 UTF-8 Markdown 或文本文件，通过文件修改记录检查修改前后全文，再重开会话核对原文。应用读取记录改为每个文件单独持久化；框架旧读取记录保留，升级后首次编辑旧文件需要重新读取。过去未保存的原文不能用当前稿件回填。回退旧版 Harness 会恢复旧的 64 KB 限制，已经保存的长稿历史仍保留。

## 集中式 Trace

- `002_trace_archive.sql` 仅用于专用 Trace 库。用维护角色在应用目录运行 `node --import tsx scripts/trace-storage.mjs init <运行角色>`，先初始化框架表，再自动执行 SQL、绑定 OSS 前缀、授权和准备分区。
- `003_trace_deletions.sql` 用于业务库。确认存在 `altflow_content.mastra_threads` 后以表所有者运行 `psql -X -v ON_ERROR_STOP=1 -f migrations/003_trace_deletions.sql`。非默认内容 schema 需先适配触发器和消费端。维护任务需要业务连接对删除队列具备 SELECT、DELETE 权限。
- `004_trace_discovery_permissions.sql` 用于已初始化的专用 Trace 库，补齐运行角色对筛选缓存表的 SELECT、INSERT、UPDATE 权限。以维护身份连接该库，用 `SELECT set_config('altflow.trace_runtime_role', '实际运行角色名', false);` 指定目标角色后，在同一连接执行该文件。先完成 `002` 初始化，再执行 `004`；新库的 `init` 已包含该授权。完成后用运行身份执行 `preflight`，并验证 Studio 的实体名称与环境筛选；运行角色仍不能创建表或修改历史归档。

两个数据库不能互换。上线、回退和核验见 [运行手册](../apps/altflow/docs/trace-storage-operations.md)。

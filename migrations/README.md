# Harness 数据库迁移

本目录只管理 AltFlow 应用拥有的 PostgreSQL 业务表。Mastra 框架的对话、知识库、向量表仍由对应存储适配器管理；DuckDB 日志库不使用本目录脚本。

## 执行

使用 Harness 的状态库连接，选择 `ALTFLOW_STATE_DATABASE_SCHEMA` 指定的 schema（默认 `altflow_state`），再人工执行：

```sh
psql -X -v ON_ERROR_STOP=1 -v state_schema=altflow_state -f migrations/001_altflow_state.sql
```

通过标准 PostgreSQL 环境变量配置连接，勿将凭据写入脚本。脚本通过 state_schema 参数创建并选择目标 schema，默认 altflow_state；参数必须与运行配置一致。`001_altflow_state.sql` 是当前业务表基线，可重复执行，不删除现有数据。若文件台账使用独立 PostgreSQL 连接 `ALTFLOW_FILES_DATABASE_URL`，同样在该连接对应 schema 执行；本脚本不适用于 SQLite。

保留现有运行初始化以兼容本地 SQLite；生产升级先审查并执行 SQL，再部署。后续变更新增 `002_用途.sql` 等增量文件，不通过修改已执行的基线升级旧库。每次变更同时更新本目录、相应初始化和部署说明。

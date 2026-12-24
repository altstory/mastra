# Trace 集中存储运行手册

Agent 在集中模式下只读写一个 PostgreSQL 数据库。所有副本共享同一数据源。服务不启动本地 Trace 归档、压缩或检查点，断库期间不会切回本地文件。DuckDB 仅用于临时 Parquet 编解码、离线导入，或明确使用本地模式的开发环境。运行日志仍由 Docker 输出到原有采集链路。

## 初始化

1. 可复用现有 RDS，单独建 Trace 库。每个环境使用独立数据库、维护角色、运行角色和私有 OSS 前缀。运行角色仅有登录和连接权限，不能继承所有者角色、创建库或角色、绕过行级安全。维护角色拥有 Trace 库。跨库仍共享 CPU、磁盘和 I/O，须监控业务延迟和连接余量。RDS 备份须覆盖这个库，OSS 归档不包含最近全部数据。
2. 按 [迁移说明](../../../migrations/README.md) 在业务库安装删除队列。部署使用默认内容 schema `altflow_content`。
3. 在应用目录执行以下命令。维护进程设置 `ALTFLOW_TRACE_STORE=postgres`、`ALTFLOW_TRACE_ARCHIVE_PREFIX=trace-v2/dev`（其他环境须替换末段）、`ALTFLOW_TRACE_URL_FILE` 指向只读维护连接文件。不要同时传入优先级更高的 `ALTFLOW_TRACE_DATABASE_URL`。归档和冷读复用应用私有 OSS 配置，仅维护任务需要归档删除权限。

```sh
node --import tsx scripts/trace-storage.mjs init trace_runtime
node --import tsx scripts/trace-storage.mjs status
```

4. Agent 只配置运行角色的 `ALTFLOW_TRACE_DATABASE_URL`、相同模式和前缀。用该身份执行 `node --import tsx scripts/trace-storage.mjs preflight`。检查权限、行级策略、触发器、归档前缀及昨天到未来 14 天的分区，要求 `missing=0`。发布脚本在停止旧容器之前执行此检查。运行连接池每个副本最多写 2、读 1；维护连接池上限 2。导出批次上限 256 条、2 MiB，等待 1 秒，队列预算 4096 条、32 MiB；排查丢弃和断连时查 `trace.capture.changed`。

## 旧库一次性导入

记录每个来源的快照摘要。停写、正常关闭并确认无 WAL，使用独立只读副本；禁止从正在写入的文件复制。旧备份先在隔离目录还原。下列命令接受离线 DuckDB 或含各信号 Parquet 文件的 v1 目录。建议按来源分开执行。

```sh
node --expose-gc --import tsx scripts/trace-storage.mjs import /snapshot/offline.duckdb dev-01
node --import tsx scripts/trace-storage.mjs archive
node --import tsx scripts/trace-storage.mjs verify
```

以逻辑 Span 而非原始开始、更新、结束事件数核对。按信号核对 ID、Trace、时间和指标值；比对冲突与过期计数。导入会移除凭证、附件和请求上下文，并对超过 8192 字节的输入、输出等字段保留预览。相同指纹重跑跳过，冲突退出码 2，超出 90 天另计。中断后重跑并独立核对目的库，不能仅按导入进度判定完成。切换前确认源文件摘要未变化。切换后验证健康检查、历史列表、详情和新写入。旧库只读封存。回退优先使用兼容集中存储的上一镜像，禁止将旧快照覆盖到当前库。

## 定时维护

升级前用维护身份按迁移说明执行 `004_trace_discovery_permissions.sql`。筛选值存放在 `mastra_observability_discovery`，查询时会刷新该缓存，因此运行角色需要 SELECT、INSERT、UPDATE。部署预检会逐项检查这三项权限，缺少任意一项均拒绝切换容器；不应通过扩大到整个 schema 的写入权限解决。

将 [维护脚本](../../../scripts/altflow-trace-maintenance.sh) 以 0700 安装到单台维护主机，使用宿主机 root 独占目录 `/etc/altflow-trace`，目录内 `maintenance.url` 仅容器 UID 1000 可读。脚本读取 `/apps/altflow/.env`，使用运行中的 Agent 镜像，独立容器运行。主机文件锁与数据库咨询锁阻止并发维护。

```cron
*/5 * * * * root /usr/local/sbin/altflow-trace-maintenance 2>&1 | logger -t altflow-trace
17 * * * * root /usr/local/sbin/altflow-trace-maintenance hourly 2>&1 | logger -t altflow-trace
```

- 每 5 分钟执行 `deletions`，按资源和线程消费业务删除队列。每小时依次处理删除、准备分区、归档、复核。监测 `trace.maintenance` 的失败、积压与最近一次成功时间。
- 归档满 7 天的完整 UTC 日。每次每种信号最多 100 批，每批最多 64 条，目标 4 MiB。上传 Parquet 和清单后回读核验，校验通过才发布索引。归档、复核可重复运行直至追平。
- 存在 `enable-release` 时，`release --apply` 仅对发布满 24 小时且再次验证成功的批次精简 Span 正文。保留统计字段和索引。详情按需回读，最多同时 2 次、单次 64 批和 32 MiB，批间检查 15 秒预算。异常时停止释放并排查 OSS；移除开关后可重复运行 `restore --apply` 恢复已精简的正文，每次最多 100 批。
- 运行角色仅可查最近 90 天。单独的 `enable-retention` 控制物理回收；默认关闭，不会自动回收过期分区和废弃对象。启用前确认备份可恢复。`retire --apply` 仅分离覆盖完整且已过期的日分区；满 24 小时后 `drop --apply` 复核归档再删除。`collect --apply` 重写部分失效的批次，退役对象再等待 24 小时才删除。不要用 OSS 固定年龄规则删除仍在引用的对象。

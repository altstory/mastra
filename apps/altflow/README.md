# Altflow 应用

Go 后端复用 AltFlow 的密码登录、令牌校验、退出和账号角色。TypeScript/Mastra 负责 Agent、模型、会话记忆和知识库。认证接入不依赖 Mastra Enterprise 登录或 RBAC。

协作代理沿用创建时的界面语言；后续直接指示和恢复执行保持该语言，用户明确要求另一种输出语言时以用户要求为准。

## 本地启动

本应用位于主仓库的 `apps/altflow`，与 `packages/playground`、`packages/playground-ui` 和 `integrations/altflow-tools` 一起由 `altflow` 分支维护。框架及工具依赖使用 `workspace:*`，安装时由根目录的 `pnpm-lock.yaml` 锁定，无需原来的独立 `mastra-preview` 目录。

需要 Node.js 24.11+、仓库指定的 pnpm、Go、PostgreSQL 和已配置的 AltFlow 账号库。从仓库根目录执行：

```sh
pnpm install --frozen-lockfile
cp apps/altflow/.env.example apps/altflow/.env
# 填写 apps/altflow/.env 后构建应用及其依赖
pnpm exec turbo build --filter=@internal/altflow --concurrency=1
```

构建依赖时逐包执行；不要从仓库根目录直接运行应用的 TypeScript 配置。

1. 启动本地 Go 后端，在 `apps/altflow/.env` 配置 `ALTFLOW_BACKEND_URL=http://127.0.0.1:8080`、`ALTFLOW_AUTH_IDENTITY_ENDPOINT=me` 和 `ALTFLOW_MODELHUB_API_KEY`。使用提供 `/auth/validate` 的部署时，将 `ALTFLOW_AUTH_IDENTITY_ENDPOINT` 设为 `validate`。
2. 配置服务端 `ALTFLOW_OSS_ACCESS_KEY_ID`、`ALTFLOW_OSS_ACCESS_KEY_SECRET`，以及 `.env.example` 中的 OSS 桶和区域。
3. 运行 `pnpm --filter @internal/altflow start`，监听 `127.0.0.1:4111`。`dev` 提供热重载，使用 DuckDB 时优先使用单进程 `start`。
4. 运行 `pnpm --filter @internal/playground dev --port 5174`，将 `/api`、`/account`、`/storage`、`/conversation-projects`、`/account-preferences`、`/altflow` 代理到 4111。

正式部署配置 `STUDIO_ALLOWED_ORIGINS`，并使用 HTTPS 和持久化存储。

### 构建与内存

全量构建依赖会同时编译几十个包，turbo 默认并行数等于核数，16GB 内存的机器可能因此内存耗尽。

- 只部署 Agent 时，依次执行 `ALTFLOW_AGENT_RUNTIME_BUILD=1 pnpm --filter @internal/altflow build:deps` 和 `ALTFLOW_AGENT_RUNTIME_BUILD=1 pnpm --filter @internal/altflow start`。此模式只构建服务依赖和专用打包入口，不构建 Studio、Factory UI 或它们的类型检查。`start:prebuilt` 无需设置此开关。
- 不设置该开关时，`build:deps` 保留完整 CLI 和 Studio 的开发构建。两种模式均限制任务并行数为 1、默认 Node 堆上限为 2GB；macOS 上交换区已用超过 3GB 时拒绝执行。`build:deps -- --dry-run` 只打印真实任务图，不执行编译，可先核对构建范围。
- 只改了 `.env` 或数据时，不需要重新构建：用 `pnpm --filter @internal/altflow start:prebuilt` 直接启动已有的 `.mastra/output`。`start` 每次都会先删除输出里的 `node_modules` 再完整构建。
- 只跑应用测试（`test`、`test:tools`）时，不需要在每个新 worktree 里重新构建依赖；复用已构建过的检出。

### 已有数据

源码合并不移动现有安装的数据库、环境文件、上传资料或工作区。切换服务前，停止旧进程并备份数据；通过 `ALTFLOW_RUNTIME_ROOT` 指向原有数据根目录，即可沿用原目录下的 `src/mastra/public/preview.db`、`data/`和 `workspace/`。`MASTRA_PREVIEW_ROOT` 作为旧配置别名继续兼容。不要让两个进程同时打开同一个 DuckDB 文件。

### 集中式 Trace

设置 `ALTFLOW_TRACE_STORE=postgres` 后，所有副本仅访问专用 PostgreSQL 数据库，按 UTC 日期归档至 OSS。服务启动不扫描本地历史库。可复用业务 RDS 实例，须分库、分权限，并核查共享 I/O 预算。初始化、迁移、维护和回退见 [Trace 运行手册](docs/trace-storage-operations.md)。

### 本地 DuckDB 模式的 OSS 增量备份和 Trace 保留

在 Agent 的 `.env` 设置 `ALTFLOW_BACKUP_PREFIX=altflow-backups/production-agent`，然后用 `start` 或 `start:prebuilt` 启动。每套部署使用独立前缀，只运行一个写入进程。备份复用应用的私有 OSS 配置，凭证需要对备份前缀有读取、写入、列举和清理权限。

- Agent 启动后立即备份，默认每 60 分钟检查一次，可用 `ALTFLOW_BACKUP_INTERVAL_MINUTES` 调整（5 到 1440）。SQLite 模式的业务库每天成功备份一次，日期按 UTC 计算。PostgreSQL 模式跳过 SQLite 业务快照，仍独立备份和归档本地 DuckDB Trace；PostgreSQL 业务数据需要数据库自身的备份策略。会话、工作记忆、知识库、数据集、向量和用户文件索引取 SQLite 一致性快照，同时保存索引引用的 OSS 文件正文。每个数据库各自取快照。
- 备份用 4 MiB 原始数据块计算 SHA-256，逐块压缩。相同数据块只保存一个对象，各恢复点用清单引用数据块。单个对象小于 1 GiB。`ALTFLOW_TRACE_MEMORY_LIMIT=1GB` 是内存限制，不是本地数据库容量限制。
- 首次启用时，`ALTFLOW_BACKUP_CLEANUP=false` 会保留本地 Trace，用于检查归档和恢复。开启 `ALTFLOW_BACKUP_CLEANUP=true` 后，已结束且超过 7 天的 Trace 才进入清理范围。每批先上传和回读校验，再删除内容仍与归档一致的本地记录。上传失败会保留记录，供下次重试。近期 Trace 有独立恢复点，已归档历史可离线读取 Parquet。
- OSS 默认保留 90 天 Trace 归档，以及最近 7 个日、4 个周、3 个月的业务恢复点，重叠恢复点只留一份。没有保留清单引用的数据块经过 7 天宽限期再回收。OSS 备份前缀超过默认 10 GiB 会写告警。请勿配置按对象年龄直接删除共享数据块的 OSS 生命周期规则。启用版本控制时，单独配置非当前版本的保留期限，否则删除后的版本仍会占用容量。
- 在线清理会执行 DuckDB 检查点，已释放的数据库块可供后续写入复用。全库压缩不在服务启动流程中执行。需要收缩物理文件时，先停止使用该文件的 Agent，再在维护窗口运行 `pnpm --filter @internal/altflow backup compact`。它复制并校验剩余数据，只有能实际缩小文件时才替换原库。命令读取 `ALTFLOW_RUNTIME_ROOT`，需要有空间暂存压缩后的库。大型数据库可单独设置 `ALTFLOW_BACKUP_COMPACT_MEMORY_LIMIT`，运行中的 Agent 仍使用原有内存配置。

离线 backup compact --if-needed 无磁盘收益后进入 7 天冷却；存活块减少至少 20% 时可提前重试。手动 backup compact 可跳过该启发式检查，但仍必须停机。容量整改见 [Trace 存储方案](docs/trace-storage-plan.md)。

使用新目录恢复。在仓库根目录执行以下任一命令。

```sh
pnpm --filter @internal/altflow backup restore business/2026-11-27.json /tmp/altflow-recovered-business
pnpm --filter @internal/altflow backup restore hot.json /tmp/altflow-recovered-traces
pnpm --filter @internal/altflow backup restore archive/DATE/HASH.json /tmp/altflow-recovered-archive
```

业务恢复会输出数据库和 `oss-objects/` 下的文件正文。切换到恢复实例前，把文件正文按相同对象键上传到该实例的私有 OSS 桶。`hot.json` 会重建 `data/observability.duckdb`。历史归档文件可用 DuckDB 的 `read_parquet` 查询。

## 模型

只注册 AltFlow ModelHub 网关，隐藏 Mastra 公共模型供应商。目录来自 `https://modelhub.altflow.cn/v1/model-catalog` 的 `free_chat_models`，不使用包含内部路由的 `/v1/models`。

选择器展示目录中的产品名称。所有登录用户都可切换 DeepSeek V4.1 Flash、Qwen3.8 Flash 和 Qwen3.8 Max，并调整当前模型的思考强度。档位来自每个模型的 `thinking_options`，切换模型时使用新模型的默认档位；选择保存在当前会话偏好中。实际调用由服务端验证所选档位，并根据该档位转换为 `target`、思考强度及预算，记录目录版本。默认使用 `altflow/deepseek-v4.1-flash` 的 `off` 档；DeepSeek 可选 `off / low / high / max`，不支持 `medium`。Go 计费入口把 DeepSeek Flash 映射到已有的 `ALTFLOW_CREATOR_FLASH_TIER`，按 operation 冻结的 Flash 价格快照结算。目录缓存 60 秒，刷新失败保留上次有效目录；首次获取失败时不提供公共模型作为替代。这里沿用 DSH 的目录、档位选择和路由规则。

ModelHub 适配器显式启用 `includeUsage`，流式请求携带 `stream_options.include_usage=true`，要求上游返回输入、输出和缓存用量。缓存是否命中由上游决定，本地 TokenCounter 只做上下文预算，不能测出供应商缓存命中。被中断的请求仍可能没有最终 usage，前端将其他已报告用量标为 `≥`，不把缺失值当成 0 或丢掉已有统计。

## 权限与数据

- `admin` 角色显示管理入口。`creator`、旧 `user` 角色可以对话和使用自己的文件工作区。每次 API 请求向 Go 校验身份，角色变更、停用、退出立即生效。
- Cookie 使用 HttpOnly、SameSite=Lax；生产环境附加 Secure。写请求校验 Origin，远程认证服务必须 HTTPS。前端隐藏入口之外，服务端也检查权限及配置覆盖。
- 会话、消息、工作记忆、观察记忆、私人知识按 Go 用户 ID 隔离，管理员也不能读取其他用户的这些私人数据。
- `library:creator` 和共享 Skill 由管理员维护，Agent 可以在内部查阅。普通账号的 API 响应隐藏内部资料清单及原始工具记录。[内部资料防爬设计](./INTERNAL-REFERENCE-POLICY.md)
- 全局管理员工作区、工作流记录和全局追踪/日志由管理员共享。正式多租户场景需另行拆分这些资源。
- `ALTFLOW_LEGACY_OWNER_ID` 可将接入账号前的本地会话明确归属给一个用户，默认不映射。

## 能力和持久化

默认开启工作记忆、跟随用户语言的标题和 DSH 检查点压缩。Agent 默认无需审批即可执行已提供的工具。共享 Skill 与创作知识由普通用户对话中的 Agent 内部使用，原文和内部调用记录不对用户展示。知识库管理、编辑器及全局可观测性保留给管理员。所有已登录用户均可通过 Agent 使用自己的私有文件工作区。AltFlow 关闭 MCP 服务，创作工具由 Agent 直接调用。

Web 自由创作会话通过 Go 网关使用 Mastra 的标题、会话记忆、任务与交互工具。用户明确自述的姓名、常用称呼和长期偏好可在同一账号的新会话中使用，创作内容、待答问题和文件访问仍按会话隔离。Web 只展示可公开的任务与工具状态。

Web 网关的纯问候消息（如 hello、你好）不触发标题生成。出现实际创作需求后，标题优先概括作品名与具体任务，不以助手自我介绍命名；已有标题和用户改名不由此规则覆盖。项目文档通过 `save_project_document` 在当前会话的全部项目文档中连续编号，首次从 `00` 开始，复制会话后接续已有最大编号。标题由内容决定，普通文档和剧本共用编号，修订沿用原文件名。多份文档按用户指定顺序逐份调用保存工具，每份成功后再调用下一份。执行前检查会拦截同一批中的多份文档保存，并要求模型重新逐份调用。保存队列覆盖草稿读取和编号分配，避免读取耗时改变调用顺序。`project_status` 展示实际已保存的文档。

项目资料保留设定与构思、大纲与剧本、参考文件和草稿分组。`save_project_document.purpose` 必填（`document`、`outline` 或 `script`），互动剧本交付自动记录 `script`，用途存入 Mastra `threadState`。不按文件名或正文片段推断；旧文件未记录用途时进入未分类，由 Agent 在保存时指定用途。

用户把自己改过的稿子贴进对话时，`save_project_document.fromUser` 只接收稿子的首句和末句，由程序从用户原消息（含 `ask_user` 的回答）逐字取出保存，不经模型重打。只贴了一部分时用 `replace` 替换原文件对应段落；整份覆盖会丢掉原有集或章时不写入，返回 `saved: false` 和原因。`save_project_document` 与 `deliver_interactive_script` 的结果都带 `length`，是程序实测的全文和分集字数；用户提过字数要求时填 `targetLength`，结果附差距。字数只作提示，不拦保存；`edit_file` 改完 `.md`、`.txt` 文件后，结果同样附上实测字数，并列出本轮被删掉或改写的原文行（相对本轮第一次修改前，挪动位置的不算）；`count-text` 和 `text-review` 用同一算法（含标点，不含空白和加粗、标题符号）。保存剧本或大纲、交付和 `edit_file` 的结果还附标点实测（`services/punctuation.ts`）：逗号与括号数量、不配对的括号引号、连用或半角标点、逗号极少或极密的集和章；`edit_file` 只列本轮新增的问题。同样只作提示。

同一账号在同一项目新建或重新打开独立对话时，复用 Mastra 会话历史中已发送的附件（含提问回答中的附件），通过文件引用读取原件。未发送的上传、其他对话生成稿不共享。分支不在重开时同步项目后续上传。

新建分支时，项目共享参考文件复制为独立文件，并在分支的 Mastra `threadState` 中记录副本标识。再次分支时按标识继承这些文件，不会带入未发送的本地上传。

Web 会话副本复用 Mastra `memory.copyThread()` 复制所选历史、工作记忆和观察记忆。该 API 不复制应用的 OSS 文件；网关在同一流程中用现有 `ConversationFiles` 和 `UserStorage` 复制当前已保存的生成稿、草稿、分类及历史中引用的附件。B 修改、删除文件不影响 A，A 后续新增或修改不自动同步至 B。从较早消息创建副本时，历史按所选消息截断，文件仍使用创建副本时的当前版本，不表示历史文件回滚。复制失败会清理本次已复制文件，不返回成功。

生成中可以把消息排入队列，或立即发给当前运行作为引导。Mastra 会在下一个可处理的位置接收引导。引导先保存到 Go 的持久队列；当前运行已结束或正在等待回答时，确认未投递的消息转为新一轮。等待回答的旧运行通过 Mastra 的取消接口释放，避免只删快照后仍占住会话。重试沿用原请求编号；结果不明时先核验原请求，不重复创建轮次。

普通账号可以使用 `GET /altflow/conversations/metrics?threadId=<会话 ID>` 读取自己的会话统计。响应包含 `metrics`（每次运行的步骤数、耗时、用量和上下文占用）和 `incomplete`（是否有尚不可读取的记录）。原始追踪接口由管理员使用。

项目文档保存后从存储回读并核对版本和内容。用户原稿整份保存默认补末尾换行；明确要求不换行时用 trailingNewline=false，结果的 endsWithNewline 给出实际状态。写入已提交但未能核实时，保存工具返回 saved=true、verified=false，互动剧本暂不交付分支图，源草稿保留。清理草稿只删除本次读取的版本。结束前按本轮各文件的实际执行结果核对任务，遇到未解决的写入或展示失败时提示 Agent 查明现稿并只补做缺失的部分。

故事台账与文件使用同一会话范围。记录可附采用稿件的路径、更新时间、适用路线和生效场次。指定路线时同时返回共通事实。来源文件更新或移除后，关联条目转入 needsReview，暂不计入项目状态。旧的账号级同名台账保留在原库，因缺少会话归属，不自动带入新范围。分支沿用复制的文件，台账独立维护。

### DSH 上下文策略

- 运行窗口采用本机 DSH ModelHub 集成的 `131,072` tokens，主模型输出最多 `8,192`；上游 `/model/info` 给出更小输入容量时取较小值。UI 展示该实际运行窗口，不再把物理 `1M` 容量当作会话预算。
- 每一步模型请求之前重新检查压力。默认阈值为 `min(窗口 × 0.8, 窗口 − 输出预留 − 65,536)`，当前为 `57,344` tokens。保留尾部预算为 `(窗口 − 输出预留) × 0.16`，当前为 `19,660` tokens。
- 先裁剪超过 8,192 个 Unicode 字符的工具文本，保留前 4,096、后 1,024；仍有压力时，用最近回答的模型生成结构化检查点。摘要内容按创作场景区分已确认决定、候选方案、待决定事项和文档版本；DSH 的触发、预算、检查点持久化与重放机制不变。工具调用与结果保持配对，当前用户请求始终保留。摘要最多预留 65,536 输出 tokens，并受摘要模型剩余容量约束；摘要不能执行工具。
- 检查点写入所属 thread 的 metadata。原始消息与工具结果保留在数据库；重启后重放检查点及近期原文。取消、空摘要、输出截断、不缩小及并发检查点冲突均不会覆盖历史。确认的上下文溢出仅重试一次，且必须先成功缩小请求。
- 关闭原先的 `48K` 截断器和观察记忆投影，避免两套历史压缩互相覆盖；旧观察记录不删除。工作记忆和自动语义召回限制在当前会话，作者偏好单独保存。
- 与 DSH 一样，触发压缩的内部压力会使用提供方真实输入用量加后续消息增量；尚无用量时采用固定密度计价。UI 占用只显示提供方实际 input tokens，不把内部压力估算当作实际 token 数。
- “轮”是至少完成一个主模型步骤的用户执行；“步”是已结束的主模型调用。工具执行、标题、压缩和子 Agent 调用不额外算作主 Agent 步数，辅助调用费用仍计入总用量。
- 文件变更归属保存在执行上下文中。即使处理器将原请求移出消息列表，后续写入仍归入本轮；新用户输入和提问回答会更新归属。

`workspace/` 是本机文件区，初始为空。自定义稿件和技能按需放入，不随源码提交。首次启动创建共享创作指南，不覆盖已有资料。知识库、工作区和会话的语义检索统一使用 ModelHub 的 `qwen3.7-text-embedding-flash-openai`，向量为 1024 维。配置沿用 `ALTFLOW_MODELHUB_API_KEY` 和 `ALTFLOW_MODELHUB_BASE_URL`，启动和检索无需下载本地模型。

`src/mastra/public/preview.db` 保存会话、知识、工作流和编辑器配置；`data/vectors.db` 保存向量，仅本地 Trace 模式使用 `data/observability.duckdb`。数据库、环境文件、缓存、工作区都不纳入 Git，部署时须单独持久化和备份。

从本地 MiniLM 升级时，先停服务，删除 `data/vectors.db` 及其 `-wal`、`-shm` 文件，在原来的 `ALTFLOW_RUNTIME_ROOT` 下运行 `pnpm --filter @internal/altflow rebuild:embeddings`，再启动 Agent。重建只读取 `preview.db` 的知识页、笔记和会话原文。工作区会在之后索引文件时使用网关生成向量。

## 验证

- `pnpm --filter @internal/altflow typecheck`：配置与适配器类型。
- 类型检查使用当前工作区依赖的 `dist/*.d.ts`。先完成开发依赖构建；`ALTFLOW_AGENT_RUNTIME_BUILD=1` 会跳过声明生成，仅用于运行镜像。不要将其他工作区的旧声明映射到检查配置，也不要通过关闭类型检查消除错误。
- `pnpm --filter @internal/altflow test`：真实 AI SDK 通过本地 HTTP ModelHub 测试服务验证目录校验、模型路由、默认思考参数、刷新与故障缓存，以及真实 Agent + 临时 LibSQL 的压缩、恢复、工具配对、模型切换、取消和溢出重试；不调用付费模型。
- 通用设置中的“繁忙时的发送行为”默认排队发送。Enter 和发送按钮遵循该选项，Cmd/Ctrl+Enter 使用另一行为；可切换为插话发送。普通用户的两种发送方式均由服务端检查会话归属。

## 用户文件与 512 MB 配额

### Office 正文读取

`read_document` 使用 DSH 同版本的 `@deepseek-ai/libreoffice-kit@0.2.3`，支持 Word（DOC/DOCX/ODT）、Excel（XLS/XLSX/ODS）、PowerPoint（PPT/PPTX/ODP）及有文字层的 PDF。Word 导出正文；表格和演示文稿先渲染为 PDF，再提取页面文字。现有 `read_file` 的文本读取也会转入此解析器，原始文件不变。

TXT 等纯文本附件可用 `read_file`、`grep` 和 `read_document` 读取或搜索。系统优先按 UTF-8 解码，失败时尝试 GB18030（兼容 GBK），下载保留上传时的编码。

解析前检查账号文件权限；临时文件随请求清理。沿用 DSH 的 50 MB 输入、60 秒转换、2 个并发和 8 个排队请求限制。正文按行分页返回，单次最多 80,000 字符。接续读取时用返回的 version 和 nextOffset，超长行将 nextCharacter 传为 characterOffset。coverage 只统计当前运行中同版正文已返回的范围，跳读到末尾后仍可按 nextMissingLine 和 nextMissingCharacter 补读。扫描件 OCR 不在此能力内；没有文字层时明确报错。运行此功能的主机需安装锁文件中对应平台的 LibreOffice Kit 原生依赖。

`pnpm --filter @internal/altflow test:tools` 使用真实 Office 引擎、合成文档和隔离文件账本，验证正文、原文件不变、跨账号拒绝及 Agent 文件工具链路。

- 文件内容使用阿里云 OSS 官方 Node.js SDK、V4 签名和 HTTPS，写入私有桶 `altflow-harness`。对象键为 `users/<用户ID的SHA256>/objects/<UUID>`；文件名和权限由服务端账本管理，不接受前端传入的用户 ID。密钥只在服务端环境中配置。
- `data/user-files.db` 保存路径、文件大小、来源、摘要、配额预留和失败清理记录。它是新建的专用文件账本，不修改账号/会话库 schema。部署时必须同时持久化、备份该账本与 OSS 对象；多实例须使用同一个账本，不能各自用本地 SQLite。
- 每个账号 `512 × 1024 × 1024` 字节。上传和 Agent 写文件共用事务配额预留，并发上传不能超额。相同上传 ID 与内容可安全重试；覆盖只计算新旧文件的大小差额。删除 OSS 成功后才释放容量；失败保留文件及容量。覆盖产生的旧对象清理失败会持久化记录，启动时和每 10 分钟重试。
- 附件先保存再发送消息。文本/其他文档通过工作区文件工具读取，图片和 PDF 同时保留原生模型输入。Agent 的文件工具、`project_status`、`read_document` 和 `present` 只访问当前会话文件；同一会话的子 Agent 共享该范围。不同会话写入同名路径不会覆盖彼此，容量仍按账号累计。生成文件在设置的存储页可下载。
- 新上传的文件只有随用户消息明确附加后，才进入该会话。旧文件只根据唯一会话的写入记录和当前内容版本恢复归属；归属不明确的文件保留在账号存储页，不自动开放给 Agent。编辑旧文件或附件会生成当前会话副本，原件保留。
- 会话文件面板通过 `/storage?thread=<会话 ID>` 获取隔离列表，并校验会话所有权；账号存储管理仍可查看自己的全部文件。逻辑路径用于 Agent 读写，`storagePath` 用于已有的鉴权预览和下载接口。
- Web 自由创作的会话文件面板支持下载和编辑 Agent 生成的文本文件，最大可编辑大小为 10 MiB。保存前校验文件版本，冲突时保留用户草稿。
- `/storage`、`/storage/upload`、`/storage/download`、`/storage/file` 每次复用 Go 身份验证；Cookie 写请求校验 Origin，下载无公共 OSS URL。页面支持容量条、文件/图像分类、搜索、下载、删除确认和错误恢复。
- 当前身份需有桶内 `users/*` 的 `oss:PutObject`、`oss:GetObject`、`oss:DeleteObject` 权限。验证前缀 `integration-tests/*` 用于独立连通性检查。删除权限缺失时页面会报错，不会伪造删除成功。
- `node --import tsx scripts/import-legacy-files.mjs` 可恢复历史会话中的原始文本附件和内联文件，按会话账本归属写入用户空间。旧 `creator-agent` 资源必须有明确的 `ALTFLOW_LEGACY_OWNER_ID`；不推断归属、不下载历史外部 URL、不改写会话，重复执行不会重复占用空间。
- `pnpm --filter @internal/altflow test` 包含真实 OSS SDK 对接本地 HTTP 边界、真实临时 LibSQL、真实文件适配器和 HTTP 路由验证，覆盖并发配额、身份隔离、Origin、重启恢复、读取/生成、下载和失败删除。

官方参考：[Mastra 文件系统](https://mastra.ai/docs/sandbox/filesystem)、[OSS Node.js SDK 初始化](https://www.alibabacloud.com/help/en/oss/initialization-10)。

## 本地集成启动

`pnpm --filter @internal/altflow start` 通过 `start-built.mjs` 编译后启动 4111 服务。它使用本仓库的 workspace 框架及工具包，不在输出目录重新安装公开包，以免覆盖本地框架实现。此入口没有热重载；修改运行代码后重新执行。Studio 开发入口仍为 5174。

部署时须携带本分支构建的框架依赖与根锁文件；公开 registry 中的同名包不能替代本分支实现。动态子智能体的契约、界面及验收边界见 [DSH-SUBAGENT-HANDOFF.md](./DSH-SUBAGENT-HANDOFF.md)。

## Context component estimates

`ContextCompaction.processLLMRequest` uses the exported Mastra `TokenCounter` from `@mastra/memory/processors` to count system instructions, converted conversation messages (including attachments), and tool definitions after pruning and checkpoint projection. The numeric estimates are persisted as `contextBreakdown` metadata on each model-step span. The UI labels these with `~`; aggregate occupancy and uncached-input usage continue to use the provider's reported usage. Historical traces without this metadata cannot retroactively acquire exact component counts.

DSH pressure pricing remains separate from these display estimates: trigger at `floor(min(W * 0.8, W - O - 65536))`, retain `floor((W - O) * 0.16)`, using a configured maximum window of 262144 and output reserve of 8192. Full original messages remain in memory storage.

Set `ALTFLOW_MEMORY_MODE` in the Agent environment to choose the conversation history mechanism, then restart the Agent.

| Value           | History mechanism                                                               |
| --------------- | ------------------------------------------------------------------------------- |
| `dsh` (default) | Existing DSH checkpoints and request budget                                     |
| `mastra`        | Native Mastra Observational Memory: Observer, Reflector, and raw history recall |

The setting applies to the creator Agent and delegated agents. In Mastra mode,
observations are scoped to the thread, routed through the server’s default ModelHub
conversation model, and run synchronously to keep the calls within the creator
operation’s metering lifecycle. The Observer triggers at 60,000 unobserved message tokens
and the Reflector at 40,000 observation tokens, giving a nominal history budget
of 100,000 tokens. Both modes read the original stored messages and
retain their independent compression records. Switch back by setting `dsh` and restarting.
If a mode was used previously, its existing records will be reused. The DSH
context breakdown estimates apply to DSH mode.

In DSH mode, Mastra loads the complete stored history instead of its default recent-message count;
observational memory is disabled so its observation cursor cannot hide original
messages before DSH applies its checkpoint. Existing observation records remain
stored but are not injected. Managed-user requests cannot re-enable observations or impose a
message-count cap. At the default capacity, AltFlow attempts compaction before
the main model request once it estimates 188416 input tokens, keeping a recent
verbatim tail budget of 40632 tokens. The context window is capped by the
selected model route when it has a smaller capacity. Checkpoints persist with
the thread and reload when the Agent is rebuilt.

## Master memory switch

The creator Agent enables working memory, semantic recall, and the selected
conversation history mechanism on the server. General settings exposes one master
switch. Disabling it sends an invocation override that disables those channels;
saved conversations are retained. Retired per-feature browser preferences no longer
override the server policy.

## 协作与恢复展示

中文界面创建协作任务时，名称和任务描述必须包含中文；子代理继承本轮语言，并在后台任务重启恢复后继续使用。已有协作历史不自动翻译。

模型限流、传输中断和输出长度限制使用不同的恢复原因，复用 Mastra 的流错误重试处理器，最多自动重试两次。Web 底部依据整轮运行状态展示；单次工具失败保留在执行过程详情，不代表整轮失败。恢复耗尽仍保留明确提示。

## 创作记忆的内容与范围

已确认的账户沟通偏好在每次面向用户的回复前加载，包含新建项目首轮和提问。它们不能覆盖系统安全规则、当前用户明确要求或工具参数结构。加载与引用可通过测试验证，实际语言模型是否遵守仍需真实模型验收。

记忆写入仍由 Agent 在对话中调用工具完成，内容按用途分层：

| 内容                                           | 保存工具                         | 自动读取范围                 |
| ---------------------------------------------- | -------------------------------- | ---------------------------- |
| 用户明确表达的长期作者偏好                     | `remember` / `author_preference` | 同一账号的会话               |
| 用户确认的项目形式、主题、禁区、采用的创作规范 | `remember` / `project_agreement` | 同一账号、同一关联项目的会话 |
| 已确认的人物、世界规则、关键事件及适用版本     | `remember` / `story_fact`        | 同一账号、同一关联项目的会话 |
| 当前目标、候选方案、假设、待选问题、执行进度   | `updateWorkingMemory`            | 当前会话                     |

项目归属复用 `/conversation-projects` 的服务端记录，不从作品名、消息内容或模型参数推断。未关联项目时，作品信息暂留当前会话；不能改存为作者偏好。移动会话后，自动加载的项目记忆随归属变化，该会话自己的历史消息仍然保留。

上传或读取创作宪法、技能、范例，不代表采用其中的规则。只有用户明确采用的条款才应形成项目约定；引用文件的条目必须保存文件路径、版本和简洁摘要。服务端校验当前账号的文件访问权限并记录文件更新时间；来源变更、不可访问或条目过期后，不再自动注入旧内容。

`remember` 和 `forget_memory` 必须引用本轮用户消息中存在的原话。服务端校验账号、会话、项目归属、原话、字段和版本；是否构成明确确认、应该归入哪一类，仍由模型根据记忆规则判断。原话校验不能证明语义判断一定正确。只有旧消息或工具返回中的文字不能直接作为本轮确认；缺少本轮用户原话时，继续保留在会话工作状态。

同一条事实使用相同 `kind`、`key` 和最新 `revision` 更正，过时修订会被拒绝。每个作者或项目范围最多保留 64 个未删除条目；满额时合并或更正已有条目。`forget_memory` 删除该条目的内容并保留修订标识，不删除历史聊天中的原话。历史自由文本工作记忆不会自动迁移成已确认的长期条目。

新账本为 `data/creative-memory.db`，必须与账号设置、项目归属、用户文件及会话库一起持久化和备份。多实例须共用同一账本。它不修改 Go 账号库。关闭记忆总开关会停止这些条目的自动读取，并撤下记忆写入和删除工具；已有数据保留。

`scripts/memory-isolation.test.mjs` 使用真实 Agent、临时 LibSQL、文件存储与 HTTP 模型边界，覆盖 `stream` / `generate`、账号/项目/会话隔离、重建后恢复、来源验证、版本更正、并发冲突、文件变更、过期、删除和关闭开关。模型响应是脚本化的，不替代真实模型的语义抽取质量评估。

## 项目与会话分组

- `/conversation-projects` GET/POST 是服务端认证接口。项目名称、会话归属、项目/会话置顶和折叠状态按账号保存于 `data/conversation-projects.db`，不依赖浏览器保存业务状态。Studio 开发代理和正式反向代理需转发此根路径。
- 写入使用创建、重命名、移动、置顶等命令，在写事务中读取最新状态并更新，避免多个页面用旧快照覆盖新数据。服务端从登录态确定账号；移动、置顶、迁移和删除都会验证会话归属。
- 老浏览器仅导入当前账号精确作用域下的旧数据，成功后清理备份。服务端保留迁移指纹，已有服务端记录优先；相同旧数据不会重新创建已删除项目。
- 删除项目的成员列表由服务端读取。删除部分失败时保留项目及未成功删除的会话，可重试；用户文件遵循原有生命周期，不随项目删除。
- 部署必须持久化并备份此账本和会话库。多实例必须共用账本，不能各持一份独立 SQLite；该账本不修改 Go 账号库或 Mastra 会话库 schema。
- `scripts/conversation-projects.test.mjs` 通过真实 HTTP 认证边界、路由和临时 LibSQL 验证跨账号隔离、重启恢复、并发修改、迁移及故障删除重试，不访问正常业务库。

### Account preferences

`/account-preferences` reads and patches memory, chat, agent editor and thread
preferences for the Go-authenticated account. The independent ledger is
`data/account-preferences.db`; keep it in server backups with the project and file
ledgers. Writes validate a per-kind schema and merge fields in a write transaction.
Cookie writes require an allowed Origin; response bodies never select an owner.
Legacy thread imports require a pre-existing owned thread and never replace an
existing server entry, including an explicit reset. The creator Agent resolves
its memory policy from this ledger; a persisted opt-out blocks history, semantic
and working-memory recall even when a client sends stale enabled options.

## 自主创作引导

用户正常描述需求，Agent 按当前问题组合已发布的创作技能，用 ask_user 展示一次一题的问答卡片。title/context 提供问题背景，选项支持说明和推荐标记，仍沿用原生暂停与恢复；回答结果保留 question/answer 供聊天历史展示。

问答选项通常为 2–4 个，校验允许最多 8 个，保留模型给出的完整有效方向。`ask_user` 在参数校验前解码字符串化的选项数组；仅容忍完整 JSON 数组后多出的一个 `}`，不补造截断内容或删除选项。预览缺少 `title` 时复用问题标题，无标题时使用问题前 100 个字符；已有标题和正文不改写。模型仍收到要求数组和预览标题的完整 Schema。暂停恢复时重新执行同一校验，避免历史记录恢复成原始错误参数。选项内容、推荐数量和预览结构仍按原有规则验证。

需求够用时通过 show_creative_brief 展示已确认、假设和待定事项，并将同一份要求写入当前项目的 00-需求确认.md。剧本通过格式校验后交付，整体质检工作流暂未启用。

代码维护的技能发布：pnpm --filter @internal/altflow publish:creator-skills。运行代码和已发布技能是两个更新步骤；发布技能保留历史版本，当前对话下一次创建工作区时读取活跃版本。

本地 `dev`、`start` 和 `start:prebuilt` 在启动服务前运行 `prepare:references`，将代码维护的知识正文和 Skill 同步到同一个 `ALTFLOW_RUNTIME_ROOT`。`build -- --build-only` 不写入运行资料库。同步失败时启动失败，避免服务只带两篇入口说明运行。重复同步不产生重复知识页或 Skill 版本。该过程沿用现有发布语义，会用源码更新同名资料；Studio 修改需先回收到源码。

用 `pnpm --filter @internal/altflow audit:references` 核对运行库是否缺页、缺技能或与源码存在差异，差异返回非零退出码。它不调用模型、不发布内容；不会核验云端实例。指定 `ALTFLOW_RUNTIME_ROOT` 检查目标运行库。`test:references` 使用临时 SQLite 和本机模拟 embedding 服务，验证首次导入、重复同步、全部启用技能的读取、引用标题解析及中文关键词搜索。整体质检技能维持停用。

## 自由创作长任务与协作状态

自由创作不按累计 token 或固定调用次数终止任务。主 Agent、子 Agent、压缩和重试共用计费记录；上下文长度仍由现有 checkpoint 压缩管理。

`ALTFLOW_CREATOR_TOKEN_BUDGET` 是首次费用预留的 token 估算量，不是任务总上限。预留即将不足时，Agent 暂候 Go 按原价格与折扣快照追加费用预留，再继续同一 operation。追加请求重放不重复扣款；结束时按真实用量结算并退还未用预留。余额不足或预留服务故障会明确中断，保留已保存进度供用户继续。单次请求仍受模型自身上下文与输出窗口约束。

主代理的单次回复结束不代表整个 operation 完成：后台子代理及其唤醒的主代理共享原费用预留，全部结束后才结算。唤醒产生的新 runId 会更新回执，等待用户回答时保留原 operation；Go 在引导或回答遇到尚未同步的 runId 时先回读回执。续额确认按额度单调更新，迟到的旧拒绝不能覆盖新批准。

产品页的协作任务侧栏读取现有子 Agent runtime 的状态、最近回复和工具进度。读取不启动或恢复模型执行，不返回内部错误、提示词或 token 统计。创作问题使用已有剧本规范，只询问内容取舍；重复的待回答事件按工具调用 ID 合并。

## 互动剧结构与材料引用

正式剧本使用同一套场景语法完成格式校验、结构检查和分支图交付。选项可指向任意已有的 `X-Y` 或 `X-Y-A` 场景；分支可再次选择，任意场景可用 `（跳转 → 场景编号）`、合流或结局收束。支持树状、网状、枢纽与有出口的循环，每个可达场景必须有通往结局的路线。多视角“编织式”是叙述组织，不限制跳转结构。

循环图的 `pathCount` 和 `maxPathScenes` 为 `null`，最短路径仍按到达结局的场景数计算。试玩支持无状态的手动选择、回访、回退和重新开始，不执行状态变量、条件门槛或次数限制。交付工具会阻止悬空目标、孤立场景及没有出口的循环。

Agent 保存生成的 Markdown/TXT 时，将内部材料路径替换为文件名；原始上传内容、工具寻址元数据和公开网址不改写。Web 对已保存文档与对话中的材料引用同样只展示文件名。已有文件不会批量重写。

## 会话文档预览

签名网关 `GET /creator-gateway/file/preview?id=<fileId>` 按用户和会话限定文件范围，返回 `{ text, format: "text" }`，设置 `Cache-Control: private, no-store`。它与 `read_document` 共用 OfficeReader 和 PDF 文本服务；无跨会话读取，也不改写原件。Web 通过 Go 的认证接口访问，不向第三方 Office 查看器发送文件。

Office 和带文字层的 PDF 显示提取正文，不保证保留原始排版。纯文本读取支持 STORY、MDX 等现有文本扩展名，以及 UTF-8、带 BOM 的 UTF-16 LE/BE、GBK、GB18030。扫描 PDF 未新增 OCR。

### 输出语言与卡片流式显示

产品页每次发送、插话都通过 `message.metadata.creatorLocale` 传递当前 `zh / en`；回答卡片后继续执行时通过 `locale` 传递。Agent 在每一步注入当前输出语言，覆盖回复、卡片标题、说明、问题、选项和新生成的正文；用户明确指定另一种创作语言时优先遵循该要求。英文界面的问候不会因输入中文而自动切换回复语言；通用题材、媒介名称与行业术语使用目标语言，不附带中文括注。明确指定输出语言、原文引用、专名和代码仍按原有规则处理。既有消息和引用原文不自动翻译。内部推理和自述规划不得写入回复或文档；模型原生 reasoning 通道继续与正文分别处理。模型将 `<think>...</think>` 放入普通文本时，通过 AI SDK middleware 接口分离前导思考块为 reasoning；正文中的标签示例和流末尾未成形的标签字符保持原样，覆盖流式和非流式输出；Web 对已保存的旧消息单独处理，不改写历史存储。未带标记的自述规划仍依赖模型遵守语言与输出约束，不能承诺全部自动识别。

`show_creative_brief`、`show_creative_work`、`ask_user` 的输入文本通过已有 SSE 工具参数事件逐步显示。模型网关先解码 JSON 字符串并执行内部资料检查，保留必要的尾部缓冲；内部工具参数不公开。前端复用 SDK 累积的参数，仅展示已到达的可见文字；问题预览和待回答表单复用同一位置与组件，工具调用到暂停事件之间保留内容，完整生成并进入待回答状态后才开放交互。停止或失败的执行不保留未完成预览。

文档成果先保存，再调用 `show_creative_work({sourcePath: 保存返回的path, work: {kind: "document", title}})`。正文从该账号已保存的文件读取；重放时接受内层等价路径，内外路径冲突仍拒绝。

### 输出截断恢复

聊天输出命中 `length` 时仍丢弃该步工具调用、保留可见正文；在同一 run 和计费 operation 中自动恢复最多两次。恢复提示要求分段写入 `drafts/`，完成后通过 `save_project_document.sourcePath` 或 `deliver_interactive_script.sourcePath` 读取草稿交付，不重新发送完整正文。内联 `content` / `script` 仍兼容，与 `sourcePath` 互斥。路径读取沿用当前账号和对话权限，剧本校验沿用原流程。

第三次截断后关闭工具，只允许一次简短说明，然后结束本轮。取消、额度不足、网络错误和步数上限仍优先结束；前端显示恢复未完成或停止重试，保留已有内容并允许新问题。恢复额度按 run 隔离，成功步骤不会自动重放。普通工具错误继续走已有的工具结果反馈流程，不直接重放未知结果的写操作。

`data-creator-output-recovery` 记录 `runId`、`attempt` 和 `retrying / summarizing / recovered / exhausted`，供实时展示和历史回放。日志保留 `finish_reason`、用量、丢弃工具名称和参数字节数，以及恢复次数与结果，不记录参数全文。额外调用按实际用量结算，必要时沿用原 operation 追加费用预留。

### 剧本交付格式与写作资料

新写、续写和改写的剧本统一使用影视剧本 Markdown：`EP01` 集标题、`1-1 夜 内 地点 人物` 场次、`△` 动作、人物对白、`【1-1 互动1】`、A/B 选项、`【1-1 互动1A】` 独立分支正文、`（1-1 互动1A、互动1B 闭合）` 和 `本集结束`。分支独立结局支持 `【失败结局】` / `【结局：名称】`，后续结局正文不会被当成另一条路线。完整原创样例在 `skills/interactive-script-writing/references/format-example.md`。

解析与分支图共用同一行级转换，只在内部识别结构，保存的 Markdown 保持原样。历史箭头格式仍可读取和分析，但 `deliver_interactive_script` 拒绝新稿沿用旧格式，并返回原文行号。空分支、仅状态标签或仅跳转不能交付；格式检查不判断对白质量或选择过程是否充分，这些由写作指令和 `screenplay-polish` 指导。错误以工具结果返回，模型可以修订草稿再提交，不把它当作会话异常。

知识库和 Skill 原本就提供给创作 Agent；按当前任务加载，而非每次注入整个资料库。正文写作明确要求读取 `interactive-script-writing` 与 `screenplay-polish`，后者复用现有对白、人物声音与动作设计知识页。`prepare:references` 会发布新增和更新的 Skill，账号工作区通过已发布版本加载；不启用已暂停的整体质检。

DeepSeek V4.1 Flash 的部署默认推理档位为 `high`，Qwen 仍沿用 `medium`。前端读取同一模型目录；用户显式选择的 `off` / `low` / `high` / `max` 优先于默认值。

剧本分析共用 `script-evidence-policy.ts`，主 Agent、协作 Agent、独立审读和评分入口均区分叙述事实、人物说法与推断。普通叙述、场景与连续动作按正常约定理解；同场不直接证明获取全部信息，概括不增加状态或用途。认定矛盾前核对对象、时间、路线和视角，条件规则不当成所有结果同时发生。只报告影响当前理解或行动的缺口；纠错只撤回无依据部分，保留正确事实。台账的“死者后续有台词”只能作为核对提示，不单独证明角色复活。此规则不启用整体质检流程。

真实模型对照使用 `node --import tsx scripts/eval-script-evidence.mjs --prompts <JSON> --output <JSONL>`。JSON 的键为对照版本名，值为完整渲染后的指令；脚本通过 ModelHub 调用真实 Agent，使用 `high` 推理档位，并保存原始回答、样本预期、指令与消息哈希及耗时。默认模型为 `deepseek-v4.1-flash`，可用 `--variant` 和 `--cases` 缩小范围，用 `--repeat` 重复同一样本。运行需配置 ModelHub 凭证，会产生模型费用；脚本不访问业务会话或写入用户稿件。样本覆盖口袋范围、知情渠道、可靠与误认叙述、分支合流、条件规则、正常时序、道具改述、真实和错误质疑。带 `previousAnswer` 与 `followup` 的样本通过实际三条对话消息验证纠错，历史回复为给定测试输入，不作为本次模型自然生成结果。结果需人工对照原文审阅，退出成功只代表调用成功。验证范围与限制见 [剧本证据判断验证记录](docs/script-evidence-validation.md)。

### 提问与可选建议

Agent 在关键信息无法合理假设、协作中存在会实质改变后续创作且尚待用户决定的取舍，或用户要求阶段评审时调用 `ask_user`。正常成果用 `show_creative_work` 展示；任务完成后可用 `suggest_replies` 返回 1–3 条原样发送的后续消息。应用层结束钩子避免建议成功后再调用模型，同时保留混合工具、未完成任务及新用户输入的继续执行。子 Agent 不提供建议工具。

前端部署、共享技能发布及完整状态约定见 [交互设计](docs/ask-user-interaction-redesign.md)。

### 会话增强的接口与验证

- Web 的排队消息保存在 Go 的 `creator_message_queue`，复用原有幂等提交、计费与接单恢复。Go 发布前须手动执行 `sql/creator_message_queue.sql`；Agent 不代建 Go 数据表。
- 子任务面板读取分页历史、用量和耗时。直接指示与中断必须属于当前会话的活跃计费运行，复用子任务运行时的既有控制方法；内部调度提示不会出现在用户历史中。
- `GET /creator-gateway/files/changes` 返回本会话各用户消息对应的文件修改，含内容版本 `version`；同时提供 `turn` 与 `path` 时返回初始与最终文本。正文快照仅覆盖 64 KiB 以内的 Markdown 和 TXT，其他文件显示修改清单。子任务写入归入父轮次。
- 附件草稿使用现有会话文件存储保存字节，浏览器草稿只保存引用；恢复失败须保留引用并提供重试，不能用空文件代替。

验收使用真实 Agent、隔离 LibSQL/文件存储、HTTP 模型边界和独立 PostgreSQL 测试库；这些测试不代表云端三服务联调或真实模型质量已经通过。

## 会话错误与文件一致性

- 工具参数在完整接收后检查 JSON 和当前工具的输入约束；真正执行时仍校验完整业务 schema、权限与作品引用。参数错误只重试该工具，最多两次。重试耗尽会禁用该工具并告知用户；创建问题卡片失败后允许用普通消息回答，不重放已成功的写入。
- 正文与进度保持流式输出。网关在已有响应累积结果上记录工具参数的字节数、SHA-256、JSON 对象有效性和 DSML 标记；不在诊断字段保存参数正文，不通过重放整轮请求来修复参数。
- 跨实例查询以持久化运行记录核对状态。未知、仍运行和可恢复中断均不因本机没有 watcher 而标记失败。状态未知不等于任务仍有执行进程，也不自动恢复已丢失的任务。
- 文件 `id` 是持久身份，保存和重命名后保持不变；`editId` 是内容版本。读取接受现有版本别名，保存必须携带开始编辑时的 `editId`，冲突返回 409 并保留草稿。启动时为现存文件补齐身份表；部署前按既有流程备份文件账本。
- 剧本结构接口返回同一文件快照的原文、UTF-16 场景/分集范围、内容摘要和结构校验结果。Web 直接读取对应范围，避免再次解析产生编号差异。文件列表列实际文件，合订稿中的分集通过“进入剧本 · 按集查看”阅读。
- 草稿保存成功不代表结构完整。不可达场景和结局等错误会随当前文件版本返回；正式交付工具在保存前拒绝结构错误。历史剧本的跳转和结局仍需按已确认的创作要求另行修订，部署不自动重写正文。

### 工具执行与重复写入

沿用 Mastra 的执行循环。相同工具和参数连续调用第 3、5、8 次时提醒模型。连续三次相同调用抛出执行错误，下一步暂时移除该工具。文件修改抛出执行错误时立即暂停该工具一步，提示模型先核对文件。暂停不代表写入已回滚。

同一次运行中相邻的相同文件修改共用执行结果。存储层通过版本和占用检查后，相同内容、来源和 MIME 类型的写入复用当前版本。此策略不保证跨进程的所有外部操作只执行一次。

### DeepSeek 工具参数

DeepSeek 聊天有工具时默认请求 ModelHub 的 deepseek-strict-v1，设置 ALTFLOW_DEEPSEEK_STRICT_TOOLS=false 可关闭。先更新网关，再发布 Agent 和 Web。只有网关响应 X-Modelhub-Tool-Mode=strict 才把可选且不接收 null 的占位字段还原为省略。原始 Schema、作品引用和权限检查仍然有效。

在 apps/altflow 运行 `node scripts/tool-input-stats.mjs < agent.log`，输入同一时间段各实例的原始日志。按模型、模式和工具统计每次调用的原始 JSON 合法率、修复前后 Schema 通过率。截断的工具计入分母，正常纯文本不计。重试按运行和首个失败调用统计，分已恢复、耗尽和未确认，不等同于业务完成率。统计日志不记录参数原文。

### 知识页读取提醒

主创作 Agent 的 `knowledge-read-reminder` 输入处理器只看最近一条用户消息之后的步骤：已加载 `interactive-script-writing` 或 `screenplay-polish`，且尚未调用 `knowledge_read`、`knowledge_search` 和 `deliver_interactive_script` 时，追加一条固定的系统提醒，条件满足后自动消失。它不阻断、不强制工具选择，消息结构异常时不做任何事。

本地 DuckDB 模式的效果统计：先复制 `data/observability.duckdb`（不要直接打开线上文件），再导出工具 span 行，交给 `node scripts/knowledge-read-stats.mjs`。只统计 `eventType = 'end'` 的行，输出按 UTC 日期和全部合计的「有交付的会话数、首次交付前读过知识页的会话数及比例、每会话读取数」。

```
duckdb copy.duckdb -c "COPY (SELECT eventType, timestamp, traceId, spanId, threadId, spanType, name FROM span_events WHERE eventType = 'end' AND spanType = 'tool_call' AND (name LIKE '%deliver_interactive_script%' OR name LIKE '%knowledge_read%' OR name LIKE '%knowledge_search%')) TO '/dev/stdout' (FORMAT json)" | node scripts/knowledge-read-stats.mjs
```

`span_events` 的 `timestamp` 为 UTC；`FORMAT json` 默认逐行输出（JSONL）。工具 span 的 `name` 形如 `tool: 'knowledge_read'`。

### 任务清单收尾

主创作 Agent 通过 Mastra 原生 `onIterationComplete` 在自然停止或建议收尾前读取 `threadState` 任务清单。本轮使用过任务工具且仍有未完成项时，要求实际执行剩余已授权工作，再调用原生 `task_check`、`task_update`、`task_complete` 更新状态。连续没有新增完成项时最多补充两次请求；取得进展后重新获得核对机会。计数和已完成任务编号按 runId 持久化到同一 threadState，进程接管不重置预算。任务状态不是执行成功的凭据，不自动勾选、不重复成功的文件写入；阻塞、停用和等待决定的事项保留未完成并说明原因。自动整体质检仍停用，不列入默认计划；用户明确要求的格式校验、分支检查与交付仍须执行。未使用任务工具的新话题不唤醒旧清单。问答暂停、取消、错误和运行步数上限沿用框架停止规则。

会话副本继续使用 Mastra 原生 copyThread 复制消息与记忆；文件按当前快照独立复制。创建目标与来源、消息边界绑定，并通过数据库行事务串行化同一目标的请求。中断后重试清理未完成副本，再复制文件，成功后标记就绪；并发冲突返回 409，不清理其他请求已完成的文件。

### 会话文件修改保护

Agent 文件工具复用 Mastra 的 ThreadStateFileReadTracker。业务读取记录按文件保存在独立的 threadState 槽中，与框架的 workspace-reads 分开；每次校验重新读取该文件的记录，成功保存后记录新版本。连续编辑不再被框架旧缓存回写误判为过期，不同文件的并行读取也不会覆盖彼此。网页手动保存使旧读取记录失效，Agent 必须重新读取正文。文件属性查询和保存工具内部的差异读取不视为模型已读。升级后第一次修改已有文件前须重新读取，不迁移旧缓存。

本轮文件变更沿用 turn_file_changes 保存 UTF-8 纯文本的完整修改前、修改后正文，不再按 64 KB 截断；同一轮保留首次原文与最后结果，重启、后续修改及删除后仍可按原轮次读取。读取修改前正文失败时，保留原稿并释放操作预留以便重试。现有二进制和非法编码文件仍不生成文本差异。旧记录中缺失的正文不会自动恢复，需从会话原文、上传原件或备份另行核对。历史读取接口沿用账号与会话隔离。

### 对话自动命名

首条有效需求被接纳后，并行调用 Mastra 的 `generateTitleFromUserMessage`，不等待整轮工具执行或问答结束。沿用 Memory 配置的标题模型和指令，标题调用纳入原有调用计量及后台任务结算。纯问候不命名；附件名称作为命名上下文，不发送文件路径。已有名称保留，生成期间发生的改名不回写覆盖。标题通过现有进展查询返回，前端调用现有 runtime 同步项目与对话名称。

### 应用结构化日志

HTTP 日志记录注册路由模板 `http_route`，动态文件名和查询参数不进入日志。未匹配请求标记为 `unmatched`，附带不含查询参数的路径 SHA-256 `http_path_hash`，供运维与访问日志核对；未知路径仍返回 404。路由内部转译的错误沿用同一字段和请求 ID，避免重复记录。

应用复用 @mastra/loggers 的 PinoLogger，输出单行 JSON 到 stdout，由现有 Docker / LoongCollector 转发 SLS。配置 ALTFLOW_ENV=dev 或 prod；默认等级 info，ALTFLOW_LOG_LEVEL=debug 用于临时诊断。未新增 SLS SDK、日志文件或云凭证。

字段包括 UTC 毫秒 timestamp、字符串 level、service=altflow-agent、配置环境 env、固定 event 和 message。请求校验或生成 request_id，响应返回 x-request-id，包括通过独立签名鉴权的创作接口。入口生成内部 trace_id，随任务回执保存，审批和跨进程恢复后继续沿用；operation ID 为 job_id，执行 run ID 为 generation_id，协作唤醒开启新运行时更换 generation_id。模型原生 Trace 与业务链路不同时，额外记录 model_trace_id，保留两者关联。

覆盖初始化、关闭、HTTP 响应建立、模型调用结果、轮次终态、归档、回收、容量预警、文件接口失败和账单待对账。HTTP duration_ms 只计算响应建立前耗时，SSE 不表示整轮结束。成功的 GET、OPTIONS、健康检查和订阅不逐次记录。可恢复备份、对账、模型请求拒绝和上游重试用 warn；重试耗尽、操作中断与请求最终失败用 error，取消用 info。每次模型调用只记一次结果，流错误帧、调用抛错和结束事件共享去重；操作终态按数据库实际状态更新记录，已完成任务不会因后续清理失败改为中断。文件接口与 HTTP 边界共用去重标记。

只输出受限标识、分类和数值白名单。请求头、URL、body、prompt、工具参数、用户文档和异常 message/stack 不进入新日志。框架的未知动态 message 归一为 Framework diagnostic，错误保留异常类和稳定错误码。应用 logger 的 Observability 自动导出关闭，避免把未过滤的同一记录写入 DuckDB；Trace/span 导出仍保留。工具校验与修复、输出恢复、流顺序诊断、草稿清理和 Trace 维护脚本均使用同一日志器；工具参数与异常正文不写入诊断日志。维护结果仅保留计数白名单，工具统计脚本兼容新 JSON 和旧日志。第三方依赖输出不能视为已全部结构化。

application-log.test.mjs 使用真实 HTTP、模型服务、子进程和 stdout 验证并发关联、合法 JSON、字段边界、内容排除和错误去重；creator-gateway.test.mjs 通过真实网关验证接纳、提问恢复、协作唤醒与取消。原 creator-route-failure.test.mjs 的 console mock 测试已由真实 HTTP 日志验收替代。上线需在 SLS 为 level/service/env/event/关联 ID/error_code 配置 JSON 解析和索引，再核实两台 ECS 四副本；本地测试不能证明 SLS 已完成解析。

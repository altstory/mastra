import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { MastraMemory } from '@mastra/core/memory';
import type { Processor } from '@mastra/core/processors';
import type { RequestContext } from '@mastra/core/request-context';
import type { MastraStorage } from '@mastra/core/storage';
import { ThreadStateFileReadTracker } from '@mastra/core/workspace';
import type { FileReadTracker } from '@mastra/core/workspace';
import { z } from 'zod';
import { creatorFileId } from '../creator-file-id';
import { FileStorageError, filePath } from '../user-storage';
import type { UserFile, UserStorage } from '../user-storage';
import { displayFileReferences } from './document-paths';
import { nextProjectDocumentNumber, projectDocumentPath, projectDocumentTitle } from './project-documents';

const sentFiles = z.array(z.object({ id: z.string() }));
const sentSignal = z.object({
  type: z.enum(['user', 'user-message']),
  metadata: z.object({ creatorAttachments: sentFiles }),
});
const sentAnswer = z.object({ attachments: sentFiles, isError: z.literal(false).optional() });

export type FileScope = { owner: string; root: string };
export const documentPurpose = z.enum(['document', 'outline', 'script']);
type DocumentPurpose = z.infer<typeof documentPurpose>;
export type WorkspaceFiles = Pick<
  UserStorage,
  'list' | 'info' | 'read' | 'write' | 'remove' | 'directories' | 'move' | 'mkdir' | 'rmdir'
>;

/** Tools share a scope only within an authenticated conversation and its child agents. */
export class ConversationFiles implements WorkspaceFiles {
  private context = new AsyncLocalStorage<FileScope>();
  private agentReads = new AsyncLocalStorage<Pick<FileReadTracker, 'recordRead' | 'getReadRecord' | 'needsReRead'>>();
  private documentWrites = new Map<string, Promise<UserFile>>();
  constructor(
    private readonly storage: UserStorage,
    private readonly mastraStorage?: MastraStorage,
  ) {}

  ledgerProject(owner: string, project: string) {
    return '/' + JSON.stringify([this.scope(owner).root, project]);
  }

  async setPurpose(owner: string, path: string, purpose: DocumentPurpose) {
    const { root } = this.scope(owner);
    const file = await this.info(owner, path);
    const store = await this.mastraStorage?.getStore('threadState');
    if (!store) return;
    const key = 'altflow-file-purpose:' + file.id;
    await store.setState({ threadId: root, type: key, value: documentPurpose.parse(purpose) });
  }

  private async purpose(owner: string, file: UserFile) {
    const { root } = this.scope(owner);
    const store = await this.mastraStorage?.getStore('threadState');
    const stored = await store?.getState({ threadId: root, type: 'altflow-file-purpose:' + file.id });
    return documentPurpose.safeParse(stored).data;
  }

  async listed(owner: string) {
    const files = await this.list(owner);
    return Promise.all(
      files.map(async file => {
        const purpose = file.source === 'upload' ? undefined : await this.purpose(owner, file);
        const category =
          file.source === 'upload'
            ? 'references'
            : file.path.startsWith('/drafts/')
              ? 'drafts'
              : purpose === 'script' || purpose === 'outline'
                ? 'scripts'
                : purpose === 'document'
                  ? 'documents'
                  : 'unclassified';
        return { ...file, category, purpose };
      }),
    );
  }

  run<T>(scope: FileScope, action: () => T): T {
    return this.context.run(scope, action);
  }
  private scope(owner: string) {
    const scope = this.context.getStore();
    if (!scope || scope.owner !== owner || !scope.root) throw new FileStorageError('需要当前会话的文件访问权限', 404);
    return { ...scope, prefix: `/conversations/${createHash('sha256').update(scope.root).digest('hex')}` };
  }
  private logical(owner: string, path: string) {
    const { prefix } = this.scope(owner);
    const normalized = filePath(path);
    return normalized.startsWith(prefix + '/') ? normalized.slice(prefix.length) : normalized;
  }
  private physical(owner: string, path: string) {
    return this.scope(owner).prefix + this.logical(owner, path);
  }
  private project(file: UserFile, path: string): UserFile {
    return { ...file, path, storagePath: file.path };
  }
  async turnChanges(owner: string) {
    const { root, prefix } = this.scope(owner);
    const changes = await this.storage.turnChanges(owner, root);
    return changes
      .filter(change => change.path.startsWith(prefix + '/'))
      .map(change => ({ ...change, path: this.logical(owner, change.path) }));
  }
  async turnDiff(owner: string, turn: string, path: string) {
    const { root } = this.scope(owner);
    return this.storage.turnDiff(owner, root, turn, this.physical(owner, path));
  }
  private async sentUploads(memory: MastraMemory, resourceId: string, threadId: string, updatedAt: Date) {
    const state = await this.mastraStorage?.getStore('threadState');
    const key = { threadId, type: 'altflow-sent-uploads' };
    const version = updatedAt.getTime();
    const cached = await state?.getState<{ version: number; ids: string[] }>(key);
    if (cached?.version === version) return new Set(cached.ids);
    const sent = new Set<string>();

    for (let page = 0; ; page++) {
      const { messages, hasMore } = await memory.recall({
        threadId,
        resourceId,
        page,
        perPage: 50,
        hideSignals: [],
        includeTotal: false,
        orderBy: { field: 'createdAt', direction: 'ASC' },
      });
      for (const message of messages) {
        if (message.role === 'signal') {
          const signal = sentSignal.safeParse(message.content.metadata?.signal);
          if (signal.success) for (const item of signal.data.metadata.creatorAttachments) sent.add(item.id);
        }
        if (message.role !== 'assistant') continue;
        for (const part of message.content.parts) {
          if (
            part.type !== 'tool-invocation' ||
            part.toolInvocation.toolName !== 'ask_user' ||
            part.toolInvocation.state !== 'result'
          )
            continue;
          const result = sentAnswer.safeParse(part.toolInvocation.result);
          if (result.success) for (const item of result.data.attachments) sent.add(item.id);
        }
      }
      if (!hasMore || !messages.length) break;
    }
    await state?.setState({ ...key, value: { version, ids: [...sent] } });
    return sent;
  }
  async restoreProjectReferences(
    memory: MastraMemory,
    owner: string,
    resourceId: string,
    projectId: string,
    thread: string,
  ) {
    const { threads } = await memory.listThreads({
      filter: { resourceId, metadata: { creatorProjectId: projectId } },
      perPage: false,
    });
    const sources = threads.filter(
      item =>
        item.id !== thread &&
        item.resourceId === resourceId &&
        item.metadata?.creatorProjectId === projectId &&
        !item.metadata?.creatorBranchPending,
    );
    if (!sources.length) return;
    const uploads = new Map<string, UserFile[]>();
    const visible = new Set((await this.links(owner, thread)).map(file => file.path));
    const targetPrefix = this.run({ owner, root: thread }, () => this.scope(owner).prefix);
    for (const file of await this.storage.list(owner)) {
      if (file.path.startsWith(targetPrefix + '/')) visible.add(file.path.slice(targetPrefix.length));
      if (file.source !== 'upload' || !file.id) continue;
      const match = /^(\/conversations\/[a-f0-9]{64})(\/uploads\/[^/]+\/[^/]+)$/.exec(file.path);
      if (!match) continue;
      const entries = uploads.get(match[1]!) ?? [];
      entries.push(this.project(file, match[2]!));
      uploads.set(match[1]!, entries);
    }

    for (const source of sources) {
      const prefix = this.run({ owner, root: source.id }, () => this.scope(owner).prefix);
      const candidates = uploads.get(prefix)?.filter(file => !visible.has(file.path));
      if (!candidates?.length) continue;
      const sent = await this.sentUploads(memory, resourceId, source.id, source.updatedAt);
      for (const file of candidates) {
        if (!sent.has(file.id!) && !sent.has(creatorFileId(file.path, file.updatedAt))) continue;
        await this.storage.linkProjectUpload(owner, thread, file.storagePath!, file.id!);
        visible.add(file.path);
      }
    }
  }
  private async links(owner: string, root: string) {
    const links = await this.storage.conversationLinks(owner, root);
    return links.map(file =>
      this.project(file, file.path.replace(/^\/conversations\/[a-f0-9]{64}(?=\/uploads\/)/, '')),
    );
  }
  async list(owner: string) {
    if (!this.context.getStore()) return [];
    const scope = this.scope(owner);
    const files = new Map((await this.links(owner, scope.root)).map(file => [file.path, file]));
    for (const file of await this.storage.list(owner, scope.prefix + '/')) {
      if (file.path.startsWith(scope.prefix + '/')) {
        const path = file.path.slice(scope.prefix.length);
        files.set(path, this.project(file, path));
      }
    }
    return [...files.values()];
  }
  async copyForBranch(owner: string, source: string, destination: string, attachmentPaths: ReadonlySet<string>) {
    const entries = await this.run({ owner, root: source }, () => this.list(owner));
    const ownPrefix = this.run({ owner, root: source }, () => this.scope(owner).prefix) + '/';
    const state = await this.mastraStorage?.getStore('threadState');
    const type = 'altflow-inherited-references';
    const inherited = new Set(await state?.getState<string[]>({ threadId: source, type }));
    const copiedReferences: string[] = [];
    const created: string[] = [];
    try {
      for (const file of entries) {
        const shared =
          file.source === 'upload' &&
          ((file.storagePath?.startsWith('/conversations/') && !file.storagePath.startsWith(ownPrefix)) ||
            (file.id && inherited.has(file.id)));
        if (file.source === 'upload' && !shared && !attachmentPaths.has(file.path)) continue;
        const snapshot = await this.run({ owner, root: source }, () => this.snapshot(owner, file.path, file.id));
        const purpose =
          file.source === 'upload'
            ? undefined
            : await this.run({ owner, root: source }, () => this.purpose(owner, file));
        await this.run({ owner, root: destination }, async () => {
          const copy = await this.write(owner, file.path, snapshot.data, {
            source: file.source,
            mimeType: file.mimeType,
            overwrite: false,
          });
          created.push(file.path);
          if (shared && copy.id) copiedReferences.push(copy.id);
          if (purpose) await this.setPurpose(owner, file.path, purpose);
        });
      }
      if (copiedReferences.length) await state?.setState({ threadId: destination, type, value: copiedReferences });
    } catch (error) {
      await this.discardBranchFiles(owner, destination, created);
      throw error;
    }
    return created;
  }

  async discardBranchFiles(owner: string, destination: string, paths: readonly string[]) {
    await this.run({ owner, root: destination }, async () => {
      for (const path of paths) await this.remove(owner, path);
    });
  }
  async info(owner: string, path: string) {
    const scope = this.scope(owner);
    path = this.logical(owner, path);
    try {
      return this.project(await this.storage.info(owner, this.physical(owner, path)), path);
    } catch (error) {
      if (!(error instanceof FileStorageError) || error.status !== 404) throw error;
      const linked = (await this.links(owner, scope.root)).find(file => file.path === path);
      if (!linked) throw error;
      return linked;
    }
  }
  async resolveId(owner: string, id: string) {
    const resolved = await this.storage.resolveId(owner, id, this.scope(owner).root);
    if (!resolved) return undefined;
    const allowed = (await this.list(owner)).find(
      file => (file.storagePath ?? file.path) === resolved.path && file.id === resolved.id,
    );
    return allowed && { ...allowed, aliasVersion: resolved.aliasVersion };
  }
  async snapshot(owner: string, path: string, expectedId?: string) {
    const entry = await this.info(owner, path);
    const snapshot = await this.storage.snapshot(owner, entry.storagePath!);
    if (expectedId && snapshot.file.id !== expectedId) throw new FileStorageError('文件不存在', 404);
    return { file: this.project(snapshot.file, entry.path), data: snapshot.data };
  }
  async read(owner: string, path: string) {
    const file = await this.info(owner, path);
    return this.storage.read(owner, file.storagePath!);
  }
  async write(owner: string, path: string, data: Buffer, options: Parameters<UserStorage['write']>[3] = {}) {
    const physical = this.physical(owner, path);
    const expectedMtime = await this.requireRead(owner, path);
    if (expectedMtime && !options.expectedMtime) options = { ...options, expectedMtime };
    if (options.source !== 'upload' && /\.(?:md|txt)$/i.test(path)) {
      data = Buffer.from(displayFileReferences(data.toString('utf8')));
    }
    if (options.expectedMtime) {
      const current = await this.info(owner, path);
      if (new Date(current.updatedAt).getTime() !== options.expectedMtime.getTime())
        throw new FileStorageError('文件已更新，请重新读取后修改', 409);
      if (current.storagePath !== physical) options = { ...options, expectedMtime: undefined, overwrite: false };
    }
    const saved = this.project(await this.storage.write(owner, physical, data, options), this.logical(owner, path));
    await this.agentReads.getStore()?.recordRead(physical, new Date(saved.updatedAt), this.scope(owner).root);
    return saved;
  }
  async saveProjectDocument(
    owner: string,
    input: string,
    content: Buffer | ((previousText: string | undefined) => Buffer | Promise<Buffer>),
    options: { requiresPreviousText?: boolean } = {},
  ) {
    const path = projectDocumentPath.parse(filePath(input));
    const key = JSON.stringify([owner, this.scope(owner).root]);
    const persist = async (target: string, previousText?: string, updatedAt?: string) => {
      const data = typeof content === 'function' ? await content(previousText) : content;
      const saved = await this.write(
        owner,
        target,
        data,
        updatedAt ? { expectedMtime: new Date(updatedAt) } : { overwrite: false },
      );
      const verified = await this.snapshot(owner, saved.path, saved.id).then(
        current =>
          current.file.updatedAt === saved.updatedAt &&
          current.data.equals(Buffer.from(displayFileReferences(data.toString('utf8')))),
        () => false,
      );
      return { ...saved, previousText, verified };
    };
    const save = async () => {
      const documents = (await this.list(owner)).filter(
        file => file.source === 'generated' && projectDocumentPath.safeParse(file.path).success,
      );
      const title = projectDocumentTitle(posix.basename(path));
      const matches = documents.filter(
        file => posix.dirname(file.path) === posix.dirname(path) && projectDocumentTitle(file.name) === title,
      );
      const existing = matches.find(file => file.path === path) ?? (matches.length === 1 ? matches[0] : undefined);
      if (existing) {
        // Previous text is advisory (lets tools report what changed); a failed read never blocks the save.
        const previousText = await this.read(owner, existing.path).then(
          bytes => bytes.toString('utf8'),
          () => undefined,
        );
        // Building on the previous text needs that text; treating a failed read as a new file would overwrite it.
        if (typeof content === 'function' && options.requiresPreviousText !== false && previousText === undefined)
          throw new FileStorageError('读取原文件失败，未保存，请重试', 409);
        return persist(existing.path, previousText, existing.updatedAt);
      }
      if (matches.length > 1) throw new FileStorageError('有多份同名文档，请指定要更新的完整文件名', 409);
      const next = nextProjectDocumentNumber(documents.map(file => file.name));
      const target = projectDocumentPath.parse(posix.join(posix.dirname(path), next + '-' + title));
      return persist(target);
    };
    const previous = this.documentWrites.get(key);
    const pending = previous ? previous.then(save, save) : save();
    this.documentWrites.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.documentWrites.get(key) === pending) this.documentWrites.delete(key);
    }
  }
  async remove(owner: string, path: string, sourceVersion?: Date) {
    const current = await this.info(owner, path);
    // Linked uploads/legacy files are shared originals; editing creates a conversation copy.
    if (current.storagePath !== this.physical(owner, path)) throw new FileStorageError('请在文件管理中删除原始文件');
    const expectedMtime = await this.requireRead(owner, path);
    await this.storage.remove(owner, current.storagePath, sourceVersion ?? expectedMtime);
  }
  async directories(owner: string) {
    if (!this.context.getStore()) return [];
    const { prefix } = this.scope(owner);
    return (await this.storage.directories(owner))
      .filter(path => path.startsWith(prefix + '/'))
      .map(path => path.slice(prefix.length));
  }
  async move(owner: string, from: string, to: string, overwrite = true) {
    const source = await this.info(owner, from);
    if (source.storagePath !== this.physical(owner, from)) throw new FileStorageError('请先复制原始文件再移动');
    const sourceVersion = await this.requireRead(owner, from);
    const targetVersion = await this.requireRead(owner, to);
    return this.storage.move(owner, source.storagePath, this.physical(owner, to), overwrite, {
      source: sourceVersion,
      target: targetVersion ?? (this.agentReads.getStore() ? null : undefined),
    });
  }
  async mkdir(owner: string, path: string) {
    return this.storage.mkdir(owner, this.physical(owner, path));
  }
  async rmdir(owner: string, path: string) {
    return this.storage.rmdir(owner, this.physical(owner, path));
  }
  private async requireRead(owner: string, path: string) {
    const tracker = this.agentReads.getStore();
    if (!tracker) return;
    let file: UserFile;
    try {
      file = await this.info(owner, path);
    } catch (error) {
      if (error instanceof FileStorageError && error.status === 404) return;
      throw error;
    }
    const key = file.storagePath!;
    const check = await tracker.needsReRead(key, new Date(file.updatedAt), this.scope(owner).root);
    if (check.needsReRead) throw new FileStorageError(check.reason!, 409);
    return (await tracker.getReadRecord(key))?.modifiedAtRead;
  }
  processor(resolve: (context: RequestContext | undefined, thread: string | undefined) => Promise<FileScope>) {
    return {
      id: 'altflow-conversation-files',
      processInputStep: async args => {
        const scope = await resolve(args.requestContext, args.messageList.serialize().memoryInfo?.threadId);
        await this.storage.linkLegacyConversationFiles(scope.owner, scope.root);
        for (const message of args.messageList.get.all.db()) {
          if (message.role !== 'user') continue;
          for (const part of message.content.parts) {
            if (part.type !== 'text' || !/^<(?:attachment|workspace-attachment)[\s>]/.test(part.text)) continue;
            const path = part.text.match(/文件已保存到当前用户工作区：(\/uploads\/[^\n<]+)/)?.[1];
            if (path) await this.storage.linkConversationUpload(scope.owner, scope.root, path);
          }
        }
        const state = await this.mastraStorage?.getStore('threadState');
        if (!state) throw new Error('Conversation file tools require threadState storage');
        const trackerFor = (path: string) => {
          const type = 'altflow-file-read:' + createHash('sha256').update(path).digest('hex');
          const store = new Proxy(state, {
            get(target, property) {
              if (property === 'getState')
                return (args: Parameters<typeof state.getState>[0]) => target.getState({ ...args, type });
              if (property === 'setState')
                return (args: Parameters<typeof state.setState>[0]) => target.setState({ ...args, type });
              return Reflect.get(target, property, target);
            },
          });
          return new ThreadStateFileReadTracker({ threadId: scope.root, store });
        };
        const tracker = {
          recordRead: (path: string, modifiedAt: Date, scope?: string) =>
            trackerFor(path).recordRead(path, modifiedAt, scope),
          getReadRecord: (path: string) => trackerFor(path).getReadRecord(path),
          needsReRead: (path: string, modifiedAt: Date, scope?: string) =>
            trackerFor(path).needsReRead(path, modifiedAt, scope),
        };
        const tools = { ...args.tools };
        for (const [name, tool] of Object.entries(tools)) {
          if (!tool || typeof tool !== 'object' || !('execute' in tool) || typeof tool.execute !== 'function') continue;
          const execute = tool.execute;
          tools[name] = {
            ...tool,
            execute: (...input: unknown[]) =>
              this.run(scope, () =>
                this.agentReads.run(tracker, async () => {
                  const read = /^(?:mastra_workspace_read_file|read_document)$/.test(name);
                  const parsed = read ? z.object({ path: z.string() }).safeParse(input[0]) : undefined;
                  const before = parsed?.success ? await this.info(scope.owner, parsed.data.path) : undefined;
                  const result = await execute.apply(tool, input);
                  if (
                    before &&
                    !(result instanceof Error) &&
                    !(result && typeof result === 'object' && 'error' in result && result.error)
                  ) {
                    await tracker.recordRead(before.storagePath!, new Date(before.updatedAt), scope.root);
                  }
                  return result;
                }),
              ),
          };
        }
        return { tools };
      },
    } satisfies Processor;
  }
}

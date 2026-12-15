import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { Processor } from '@mastra/core/processors';
import type { RequestContext } from '@mastra/core/request-context';
import { displayFileReferences } from './document-paths';
import { nextProjectDocumentNumber, projectDocumentPath, projectDocumentTitle } from './project-documents';
import { FileStorageError, filePath } from '../user-storage';
import type { UserFile, UserStorage } from '../user-storage';

export type FileScope = { owner: string; root: string };
export type WorkspaceFiles = Pick<
  UserStorage,
  'list' | 'info' | 'read' | 'write' | 'remove' | 'directories' | 'move' | 'mkdir' | 'rmdir'
>;

/** Tools share a scope only within an authenticated conversation and its child agents. */
export class ConversationFiles implements WorkspaceFiles {
  private context = new AsyncLocalStorage<FileScope>();
  private documentWrites = new Map<string, Promise<UserFile>>();
  constructor(private readonly storage: UserStorage) {}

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
  async list(owner: string) {
    if (!this.context.getStore()) return [];
    const scope = this.scope(owner);
    const files = new Map((await this.storage.conversationLinks(owner, scope.root)).map(file => [file.path, file]));
    for (const file of await this.storage.list(owner)) {
      if (file.path.startsWith(scope.prefix + '/')) {
        const path = file.path.slice(scope.prefix.length);
        files.set(path, this.project(file, path));
      }
    }
    return [...files.values()];
  }
  async copyUploads(owner: string, source: string, destination: string, paths: ReadonlySet<string>) {
    const uploads = await this.run({ owner, root: source }, () => this.list(owner));
    for (const file of uploads) {
      if (file.source !== 'upload' || !paths.has(file.path)) continue;
      const data = await this.run({ owner, root: source }, () => this.read(owner, file.path));
      await this.run({ owner, root: destination }, async () => {
        try {
          await this.write(owner, file.path, data, { source: 'upload', overwrite: false });
        } catch (error) {
          if (!(error instanceof FileStorageError) || error.status !== 409) throw error;
        }
      });
    }
  }
  async info(owner: string, path: string) {
    const scope = this.scope(owner);
    path = this.logical(owner, path);
    try {
      return this.project(await this.storage.info(owner, this.physical(owner, path)), path);
    } catch (error) {
      if (!(error instanceof FileStorageError) || error.status !== 404) throw error;
      const linked = (await this.storage.conversationLinks(owner, scope.root)).find(file => file.path === path);
      if (!linked) throw error;
      return this.project(linked, path);
    }
  }
  async resolveId(owner: string, id: string) {
    const resolved = await this.storage.resolveId(owner, id);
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
    if (options.source !== 'upload' && /\.(?:md|txt)$/i.test(path)) {
      data = Buffer.from(displayFileReferences(data.toString('utf8')));
    }
    if (options.expectedMtime) {
      const current = await this.info(owner, path);
      if (new Date(current.updatedAt).getTime() !== options.expectedMtime.getTime())
        throw new FileStorageError('文件已更新，请重新读取后修改', 409);
      if (current.storagePath !== physical) options = { ...options, expectedMtime: undefined, overwrite: false };
    }
    return this.project(await this.storage.write(owner, physical, data, options), this.logical(owner, path));
  }
  async saveProjectDocument(owner: string, input: string, data: Buffer) {
    const path = projectDocumentPath.parse(filePath(input));
    const project = '/' + path.split('/').slice(1, 3).join('/') + '/';
    const key = JSON.stringify([owner, this.physical(owner, project)]);
    const save = async () => {
      const documents = (await this.list(owner)).filter(
        file =>
          file.source === 'generated' &&
          file.path.startsWith(project) &&
          projectDocumentPath.safeParse(file.path).success,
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
        const saved = await this.write(owner, existing.path, data, { expectedMtime: new Date(existing.updatedAt) });
        return Object.assign(saved, { previousText });
      }
      if (matches.length > 1) throw new FileStorageError('有多份同名文档，请指定要更新的完整文件名', 409);
      const next = nextProjectDocumentNumber(documents.map(file => file.name));
      const target = projectDocumentPath.parse(posix.join(posix.dirname(path), next + '-' + title));
      return this.write(owner, target, data, { overwrite: false });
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
  async remove(owner: string, path: string) {
    const current = await this.info(owner, path);
    // Linked uploads/legacy files are shared originals; editing creates a conversation copy.
    if (current.storagePath !== this.physical(owner, path)) throw new FileStorageError('请在文件管理中删除原始文件');
    await this.storage.remove(owner, current.storagePath);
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
    return this.storage.move(owner, source.storagePath, this.physical(owner, to), overwrite);
  }
  async mkdir(owner: string, path: string) {
    return this.storage.mkdir(owner, this.physical(owner, path));
  }
  async rmdir(owner: string, path: string) {
    return this.storage.rmdir(owner, this.physical(owner, path));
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
        const tools = { ...args.tools };
        for (const [name, tool] of Object.entries(tools)) {
          if (!tool || typeof tool !== 'object' || !('execute' in tool) || typeof tool.execute !== 'function') continue;
          const execute = tool.execute;
          tools[name] = {
            ...tool,
            execute: (...input: unknown[]) => this.run(scope, () => execute.apply(tool, input)),
          };
        }
        return { tools };
      },
    } satisfies Processor;
  }
}

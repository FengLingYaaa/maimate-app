/**
 * v1.20.0：快照文件仓库。一份快照一个文件 + 一个索引文件；读写通过可注入的 FsAdapter，
 * App 内用 expo-file-system（snapshot-fs.ts），node 回归用内存实现。
 *
 * 目录布局（根目录由调用方给定，App 内为 documentDirectory/score-snapshots/）：
 *   index.json          { v, items: SnapshotMeta[] }，新 → 旧
 *   <id>.json           StoredSnapshotRecord（关键帧或增量）
 *
 * 不变式：items 按 syncedAt 新 → 旧；delta 的 base 一定是紧邻的更旧一份且存在；
 * 链长（距最近关键帧）不超过 KEYFRAME_INTERVAL − 1。删除/裁剪时会把受影响的那份重新编码。
 */

import type { ScoreSnapshot } from './types';
import {
  KEYFRAME_INTERVAL,
  applySnapshotRecord,
  encodeSnapshot,
  metaOf,
  parseSnapshotRecord,
  serializeRecord,
  utf8Length,
  type SnapshotMeta,
  type StoredSnapshotRecord,
} from './snapshot-codec';

export interface FsAdapter {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface SnapshotArchive {
  v: 1;
  /** 新 → 旧。 */
  records: StoredSnapshotRecord[];
}

const INDEX_FILE = 'index.json';

function recordFile(id: string): string {
  // id 形如 snapshot-1733712000000；只保留安全字符作文件名。
  return `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;
}

export class SnapshotRepository {
  private items: SnapshotMeta[] = [];
  private loaded = false;
  /** 最近解码过的快照（同步时总要读最新一份做增量基准）。 */
  private cache = new Map<string, ScoreSnapshot>();

  constructor(private readonly fs: FsAdapter, private readonly root: string) {}

  private path(name: string): string {
    return `${this.root}${name}`;
  }

  async load(): Promise<SnapshotMeta[]> {
    if (this.loaded) return this.list();
    const raw = await this.fs.read(this.path(INDEX_FILE));
    let items: SnapshotMeta[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { items?: SnapshotMeta[] };
        if (Array.isArray(parsed.items)) {
          items = parsed.items.filter(item => item && typeof item.id === 'string' && Number.isFinite(item.syncedAt));
        }
      } catch {
        items = [];
      }
    }
    this.items = items.sort((left, right) => right.syncedAt - left.syncedAt);
    this.loaded = true;
    return this.list();
  }

  list(): SnapshotMeta[] {
    return this.items.map(item => ({ ...item }));
  }

  totalBytes(): number {
    return this.items.reduce((sum, item) => sum + item.bytes, 0);
  }

  private async saveIndex(): Promise<void> {
    await this.fs.write(this.path(INDEX_FILE), JSON.stringify({ v: 1, items: this.items }));
  }

  private async readRecord(id: string): Promise<StoredSnapshotRecord> {
    const raw = await this.fs.read(this.path(recordFile(id)));
    if (!raw) throw new Error(`快照文件缺失：${id}`);
    const record = parseSnapshotRecord(JSON.parse(raw));
    if (!record) throw new Error(`快照文件损坏：${id}`);
    return record;
  }

  private async writeRecord(record: StoredSnapshotRecord): Promise<SnapshotMeta> {
    const content = serializeRecord(record);
    await this.fs.write(this.path(recordFile(record.id)), content);
    return metaOf(record, utf8Length(content));
  }

  /** 距最近关键帧的链长（关键帧为 0）。 */
  private depthOf(index: number): number {
    let depth = 0;
    for (let cursor = index; cursor < this.items.length && this.items[cursor].kind === 'delta'; cursor += 1) depth += 1;
    return depth;
  }

  /** 读取并解码一份完整快照（沿 base 链回到关键帧）。 */
  async get(id: string): Promise<ScoreSnapshot> {
    await this.load();
    const cached = this.cache.get(id);
    if (cached) return cached;
    const chain: StoredSnapshotRecord[] = [];
    let cursor: string | undefined = id;
    let base: ScoreSnapshot | null = null;
    while (cursor) {
      const hit = this.cache.get(cursor);
      if (hit) {
        base = hit;
        break;
      }
      const record = await this.readRecord(cursor);
      chain.push(record);
      if (record.kind === 'key') break;
      cursor = record.base;
      if (chain.length > this.items.length + 1) throw new Error('快照链出现循环');
    }
    let snapshot: ScoreSnapshot | null = base;
    for (let index = chain.length - 1; index >= 0; index -= 1) snapshot = applySnapshotRecord(chain[index], snapshot);
    if (!snapshot) throw new Error(`无法解码快照：${id}`);
    this.remember(snapshot);
    return snapshot;
  }

  private remember(snapshot: ScoreSnapshot): void {
    this.cache.delete(snapshot.id);
    this.cache.set(snapshot.id, snapshot);
    // 只留最近用过的几份，避免 500 份全部常驻内存。
    while (this.cache.size > 4) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
    }
  }

  /** 新增一份（最新），再裁剪到 limit 份。 */
  async add(snapshot: ScoreSnapshot, limit: number): Promise<SnapshotMeta[]> {
    await this.load();
    const newest = this.items[0];
    const base = newest && newest.syncedAt <= snapshot.syncedAt ? await this.get(newest.id) : null;
    const asKeyframe = !base || this.depthOf(0) + 1 >= KEYFRAME_INTERVAL;
    const record = encodeSnapshot(snapshot, base, asKeyframe);
    const meta = await this.writeRecord(record);
    this.items = [meta, ...this.items.filter(item => item.id !== meta.id)].sort((left, right) => right.syncedAt - left.syncedAt);
    this.remember(snapshot);
    await this.trimTo(limit, false);
    await this.saveIndex();
    return this.list();
  }

  /** 只保留最新 limit 份。新的最旧一份若是增量，改写成关键帧。 */
  async trimTo(limit: number, persistIndex = true): Promise<SnapshotMeta[]> {
    await this.load();
    const keep = Math.max(1, Math.floor(limit));
    if (this.items.length > keep) {
      const newOldestIndex = keep - 1;
      const newOldest = this.items[newOldestIndex];
      if (newOldest.kind === 'delta') {
        const full = await this.get(newOldest.id);
        this.items[newOldestIndex] = await this.writeRecord(encodeSnapshot(full, null, true));
      }
      const dropped = this.items.slice(keep);
      this.items = this.items.slice(0, keep);
      for (const item of dropped) {
        this.cache.delete(item.id);
        await this.fs.remove(this.path(recordFile(item.id)));
      }
    }
    if (persistIndex) await this.saveIndex();
    return this.list();
  }

  /** 删除任意一份；以它为基准的那份（紧邻更新的一份）先解码，再按新的基准重新编码。 */
  async remove(id: string): Promise<SnapshotMeta[]> {
    await this.load();
    const index = this.items.findIndex(item => item.id === id);
    if (index < 0) return this.list();
    const newer = index > 0 ? this.items[index - 1] : null;
    if (newer && newer.kind === 'delta' && newer.base === id) {
      const newerFull = await this.get(newer.id);
      const older = index + 1 < this.items.length ? this.items[index + 1] : null;
      const olderFull = older ? await this.get(older.id) : null;
      // 删除后 newer 的链长 = older 的链长 + 1。
      const olderDepth = older ? this.depthOf(index + 1) : 0;
      const asKeyframe = !olderFull || olderDepth + 1 >= KEYFRAME_INTERVAL;
      this.items[index - 1] = await this.writeRecord(encodeSnapshot(newerFull, olderFull, asKeyframe));
    }
    this.items.splice(index, 1);
    this.cache.delete(id);
    await this.fs.remove(this.path(recordFile(id)));
    await this.saveIndex();
    return this.list();
  }

  async clear(): Promise<void> {
    await this.load();
    for (const item of this.items) await this.fs.remove(this.path(recordFile(item.id)));
    this.items = [];
    this.cache.clear();
    await this.fs.remove(this.path(INDEX_FILE));
  }

  /** 用一组完整快照（任意顺序）整体替换仓库：旧版 AsyncStorage 迁移与旧格式备份恢复。 */
  async replaceWithSnapshots(snapshots: ScoreSnapshot[], limit: number): Promise<SnapshotMeta[]> {
    await this.clear();
    const ordered = [...snapshots]
      .filter(snapshot => snapshot && Array.isArray(snapshot.scores) && Number.isFinite(snapshot.syncedAt))
      .sort((left, right) => left.syncedAt - right.syncedAt)
      .slice(-Math.max(1, Math.floor(limit)));
    const seen = new Set<string>();
    let previous: ScoreSnapshot | null = null;
    let depth = 0;
    const metas: SnapshotMeta[] = [];
    for (const snapshot of ordered) {
      if (seen.has(snapshot.id)) continue;
      seen.add(snapshot.id);
      const asKeyframe = !previous || depth + 1 >= KEYFRAME_INTERVAL;
      const meta = await this.writeRecord(encodeSnapshot(snapshot, previous, asKeyframe));
      depth = asKeyframe ? 0 : depth + 1;
      metas.push(meta);
      previous = snapshot;
    }
    this.items = metas.sort((left, right) => right.syncedAt - left.syncedAt);
    this.cache.clear();
    if (previous) this.remember(previous);
    await this.saveIndex();
    return this.list();
  }

  /** 备份用：导出全部记录（已编码，体积小）。 */
  async exportArchive(): Promise<SnapshotArchive> {
    await this.load();
    const records: StoredSnapshotRecord[] = [];
    for (const item of this.items) records.push(await this.readRecord(item.id));
    return { v: 1, records };
  }

  /** 恢复用：整体替换为备份里的记录。链不完整的记录丢弃；返回保留的份数。 */
  async importArchive(archive: SnapshotArchive, limit: number): Promise<number> {
    const valid = validateSnapshotArchive(archive);
    await this.clear();
    const metas: SnapshotMeta[] = [];
    for (const record of valid) metas.push(await this.writeRecord(record));
    this.items = metas.sort((left, right) => right.syncedAt - left.syncedAt);
    await this.trimTo(limit);
    return this.items.length;
  }
}

/**
 * 校验备份里的快照记录：逐条校验格式，按时间新 → 旧排序，
 * delta 的 base 必须是紧邻更旧的那条，否则从该条起（及更新的依赖链）丢弃。
 */
export function validateSnapshotArchive(input: unknown, maxRecords = 1000): StoredSnapshotRecord[] {
  if (!input || typeof input !== 'object') return [];
  const raw = (input as { records?: unknown }).records;
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, StoredSnapshotRecord>();
  for (const value of raw.slice(0, maxRecords)) {
    const record = parseSnapshotRecord(value);
    if (record) byId.set(record.id, record);
  }
  const ascending = [...byId.values()].sort((left, right) => left.syncedAt - right.syncedAt);
  const kept: StoredSnapshotRecord[] = [];
  let depth = 0;
  for (const record of ascending) {
    const previous = kept[kept.length - 1];
    if (record.kind === 'delta') {
      if (!previous || record.base !== previous.id || depth + 1 >= KEYFRAME_INTERVAL * 2) continue;
      depth += 1;
    } else depth = 0;
    kept.push(record);
  }
  return kept.reverse();
}

/** 内存实现：node 回归用。 */
export function createMemoryFs(): FsAdapter & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async read(path) {
      return files.has(path) ? files.get(path)! : null;
    },
    async write(path, content) {
      files.set(path, content);
    },
    async remove(path) {
      files.delete(path);
    },
  };
}

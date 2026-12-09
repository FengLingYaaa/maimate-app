/**
 * v1.20.0：B50 历史（纯函数 + 文件仓库）。
 *
 * 每次成绩同步成功（以及从快照补录）保存一份精简 B50：总分、B35/B15 小计、50 首的
 * 曲目 ID、SD/DX、难度、定数、达成率、单曲 Rating。曲名与曲绘展示时从曲库取。
 * 与上一份完全相同时不重复存。一份约 2–3 KB，一份一个文件 + 索引（与快照仓库相同的 FsAdapter）。
 *
 * 口径说明：同步时保存的是当时曲库算出的 B50；从快照补录的是「用补录那一刻的曲库」重算的，
 * 版本更新后新旧曲池或定数变化时，补录结果可能与当时游戏内显示略有出入（页面会标注「补录」）。
 */

import type { MusicData, PlayerScore } from './types';
import { computeB50 } from './b50';
import type { FsAdapter } from './snapshot-repository';

export const B50_HISTORY_VERSION = 1;
export const B50_HISTORY_MAX_RECORDS = 3000;

/** [songId, type(0=SD,1=DX), difficultyIndex, ds, achievement, rating, pool(0=旧 B35,1=新 B15)] */
export type B50Tuple = [string, 0 | 1, number, number, number, number, 0 | 1];

export interface B50HistoryRecord {
  v: number;
  id: string;
  /** ISO 8601。 */
  at: string;
  total: number;
  oldSum: number;
  newSum: number;
  serverRating: number | null;
  /** 'sync' = 同步当时保存；'backfill' = 从本机快照补录。 */
  source: 'sync' | 'backfill';
  entries: B50Tuple[];
}

export interface B50HistoryMeta {
  id: string;
  at: string;
  total: number;
  serverRating: number | null;
  source: 'sync' | 'backfill';
}

export interface B50HistoryEntry {
  songId: string;
  musicType: 'SD' | 'DX';
  difficultyIndex: number;
  ds: number;
  achievement: number;
  rating: number;
  pool: 'new' | 'old';
  /** 池内排名（1 起）。 */
  poolRank: number;
  title: string;
}

export function b50RecordId(atMs: number): string {
  return `b50-${atMs}`;
}

export function buildB50HistoryRecord(
  rawData: MusicData[],
  scores: PlayerScore[],
  atMs: number,
  serverRating: number | null,
  source: 'sync' | 'backfill',
): B50HistoryRecord {
  const b50 = computeB50(rawData, scores);
  return {
    v: B50_HISTORY_VERSION,
    id: b50RecordId(atMs),
    at: new Date(atMs).toISOString(),
    total: b50.total,
    oldSum: b50.oldSum,
    newSum: b50.newSum,
    serverRating,
    source,
    entries: b50.entries.map(entry => [
      entry.songId,
      entry.musicType === 'DX' ? 1 : 0,
      entry.difficultyIndex,
      entry.ds,
      entry.achievement,
      entry.rating,
      entry.pool === 'new' ? 1 : 0,
    ]),
  };
}

/** 两份 B50 的内容（50 首 + 总分）是否完全相同。 */
export function sameB50(left: B50HistoryRecord | null, right: B50HistoryRecord | null): boolean {
  if (!left || !right) return false;
  if (left.total !== right.total || left.entries.length !== right.entries.length) return false;
  return JSON.stringify(left.entries) === JSON.stringify(right.entries);
}

export function metaOfB50(record: B50HistoryRecord): B50HistoryMeta {
  return { id: record.id, at: record.at, total: record.total, serverRating: record.serverRating, source: record.source };
}

/** 解码为展示用条目（按池、池内 Rating 降序编号），曲名从曲库取。 */
export function expandB50Record(record: B50HistoryRecord, rawData: MusicData[]): { newEntries: B50HistoryEntry[]; oldEntries: B50HistoryEntry[] } {
  const titleByKey = new Map(rawData.map(music => [`${music.id}:${music.type}`, music.title]));
  const all = record.entries.map(tuple => {
    const musicType: 'SD' | 'DX' = tuple[1] === 1 ? 'DX' : 'SD';
    return {
      songId: tuple[0],
      musicType,
      difficultyIndex: tuple[2],
      ds: tuple[3],
      achievement: tuple[4],
      rating: tuple[5],
      pool: tuple[6] === 1 ? 'new' as const : 'old' as const,
      poolRank: 0,
      title: titleByKey.get(`${tuple[0]}:${musicType}`) ?? `曲目 ${tuple[0]}`,
    };
  });
  const rankPool = (pool: 'new' | 'old') => all
    .filter(entry => entry.pool === pool)
    .sort((left, right) => right.rating - left.rating || right.ds - left.ds)
    .map((entry, index) => ({ ...entry, poolRank: index + 1 }));
  return { newEntries: rankPool('new'), oldEntries: rankPool('old') };
}

export interface B50Comparison {
  /** 后一份新进 B50 的谱面。 */
  entered: B50HistoryEntry[];
  /** 后一份掉出 B50 的谱面。 */
  left: B50HistoryEntry[];
  /** 两份都在、但达成率或 Rating 变化的谱面（after 的数据 + 变化量）。 */
  improved: Array<B50HistoryEntry & { ratingDelta: number; achievementBefore: number }>;
  totalDelta: number;
}

export function compareB50Records(before: B50HistoryRecord, after: B50HistoryRecord, rawData: MusicData[]): B50Comparison {
  const expand = (record: B50HistoryRecord) => {
    const { newEntries, oldEntries } = expandB50Record(record, rawData);
    return new Map([...newEntries, ...oldEntries].map(entry => [`${entry.musicType}:${entry.songId}:${entry.difficultyIndex}`, entry]));
  };
  const beforeMap = expand(before);
  const afterMap = expand(after);
  const entered: B50HistoryEntry[] = [];
  const improved: B50Comparison['improved'] = [];
  for (const [key, entry] of afterMap) {
    const previous = beforeMap.get(key);
    if (!previous) entered.push(entry);
    else if (previous.achievement !== entry.achievement || previous.rating !== entry.rating) {
      improved.push({ ...entry, ratingDelta: entry.rating - previous.rating, achievementBefore: previous.achievement });
    }
  }
  const left = [...beforeMap].filter(([key]) => !afterMap.has(key)).map(([, entry]) => entry);
  const byRating = (a: { rating: number }, b: { rating: number }) => b.rating - a.rating;
  return {
    entered: entered.sort(byRating),
    left: left.sort(byRating),
    improved: improved.sort((a, b) => b.ratingDelta - a.ratingDelta),
    totalDelta: after.total - before.total,
  };
}

function isB50Tuple(value: unknown): value is B50Tuple {
  return Array.isArray(value) && value.length === 7 && typeof value[0] === 'string'
    && (value[1] === 0 || value[1] === 1) && Number.isInteger(value[2])
    && [value[3], value[4], value[5]].every(item => typeof item === 'number' && Number.isFinite(item))
    && (value[6] === 0 || value[6] === 1);
}

export function parseB50Record(value: unknown): B50HistoryRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as B50HistoryRecord;
  if (record.v !== B50_HISTORY_VERSION || typeof record.id !== 'string' || !record.id) return null;
  if (typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))) return null;
  if (![record.total, record.oldSum, record.newSum].every(Number.isFinite)) return null;
  if (record.serverRating !== null && !Number.isFinite(record.serverRating)) return null;
  if (record.source !== 'sync' && record.source !== 'backfill') return null;
  if (!Array.isArray(record.entries) || record.entries.length > 60 || !record.entries.every(isB50Tuple)) return null;
  return record;
}

/** 备份：B50 历史整体（数量多也很小，3000 份约 7 MB 上限内；正常远小于此）。 */
export function normalizeB50Records(input: unknown, limit = B50_HISTORY_MAX_RECORDS): B50HistoryRecord[] {
  if (!Array.isArray(input)) return [];
  const byId = new Map<string, B50HistoryRecord>();
  for (const value of input) {
    const record = parseB50Record(value);
    if (record) byId.set(record.id, record);
  }
  return [...byId.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

const INDEX_FILE = 'index.json';
const fileOf = (id: string) => `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;

/** B50 历史文件仓库：index.json（新 → 旧）+ 每份一个文件。 */
export class B50HistoryRepository {
  private items: B50HistoryMeta[] = [];
  private loaded = false;
  private latest: B50HistoryRecord | null = null;

  constructor(private readonly fs: FsAdapter, private readonly root: string) {}

  async load(): Promise<B50HistoryMeta[]> {
    if (!this.loaded) {
      const raw = await this.fs.read(`${this.root}${INDEX_FILE}`);
      let items: B50HistoryMeta[] = [];
      try {
        const parsed = raw ? JSON.parse(raw) as { items?: B50HistoryMeta[] } : null;
        if (parsed && Array.isArray(parsed.items)) items = parsed.items.filter(item => item && typeof item.id === 'string' && typeof item.at === 'string');
      } catch {
        items = [];
      }
      this.items = items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      this.loaded = true;
    }
    return this.list();
  }

  list(): B50HistoryMeta[] {
    return this.items.map(item => ({ ...item }));
  }

  async get(id: string): Promise<B50HistoryRecord> {
    if (this.latest?.id === id) return this.latest;
    const raw = await this.fs.read(`${this.root}${fileOf(id)}`);
    const record = raw ? parseB50Record(JSON.parse(raw)) : null;
    if (!record) throw new Error(`B50 历史记录缺失或损坏：${id}`);
    return record;
  }

  private async saveIndex(): Promise<void> {
    await this.fs.write(`${this.root}${INDEX_FILE}`, JSON.stringify({ v: 1, items: this.items }));
  }

  /** 保存一份；与时间上紧邻的更早一份内容相同、或同一时刻已有记录时跳过。返回是否写入。 */
  async add(record: B50HistoryRecord): Promise<boolean> {
    const added = await this.addMany([record]);
    return added > 0;
  }

  /** 批量保存（补录用）：按时间升序逐份去重，只写一次索引。返回写入份数。 */
  async addMany(records: B50HistoryRecord[]): Promise<number> {
    await this.load();
    const existingAt = new Set(this.items.map(item => Date.parse(item.at)));
    let added = 0;
    for (const record of [...records].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      const at = Date.parse(record.at);
      if (existingAt.has(at)) continue;
      const previousMeta = this.items.find(item => Date.parse(item.at) < at);
      const previous = previousMeta ? await this.get(previousMeta.id).catch(() => null) : null;
      if (sameB50(previous, record)) continue;
      await this.fs.write(`${this.root}${fileOf(record.id)}`, JSON.stringify(record));
      this.items = [metaOfB50(record), ...this.items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      existingAt.add(at);
      if (this.items[0].id === record.id) this.latest = record;
      added += 1;
    }
    if (this.items.length > B50_HISTORY_MAX_RECORDS) {
      for (const item of this.items.slice(B50_HISTORY_MAX_RECORDS)) await this.fs.remove(`${this.root}${fileOf(item.id)}`);
      this.items = this.items.slice(0, B50_HISTORY_MAX_RECORDS);
    }
    if (added > 0) await this.saveIndex();
    return added;
  }

  async exportAll(): Promise<B50HistoryRecord[]> {
    await this.load();
    const records: B50HistoryRecord[] = [];
    for (const item of this.items) {
      const record = await this.get(item.id).catch(() => null);
      if (record) records.push(record);
    }
    return records;
  }

  async replaceAll(records: B50HistoryRecord[]): Promise<void> {
    await this.clear();
    for (const record of records) await this.fs.write(`${this.root}${fileOf(record.id)}`, JSON.stringify(record));
    this.items = records.map(metaOfB50).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    this.latest = null;
    await this.saveIndex();
  }

  async clear(): Promise<void> {
    await this.load();
    for (const item of this.items) await this.fs.remove(`${this.root}${fileOf(item.id)}`);
    this.items = [];
    this.latest = null;
    await this.fs.remove(`${this.root}${INDEX_FILE}`);
  }
}

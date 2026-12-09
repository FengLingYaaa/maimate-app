/**
 * v1.20.0：成绩快照的精简 + 增量编码（纯函数，node 回归可直接运行）。
 *
 * 背景：v1.13–v1.19 把全部快照整体 JSON 存在一个 AsyncStorage 键里。每条 PlayerScore 约 266 B，
 * 1000 条成绩一份约 0.27 MB，而 Android AsyncStorage 整库默认上限 6 MB，
 * 设置允许的 1000 份实际存不下。现在：
 *  - 精简：每条成绩存成元组，曲名/等级文字/评级这些能从曲库或达成率得到的字段不存（约 60–70 B/条）；
 *  - 增量：每 KEYFRAME_INTERVAL 份存一个完整关键帧，其余只存相对上一份（更旧那份）的变化；
 *  - 每份一个文件（见 snapshot-repository.ts），列表页只读索引。
 */

import type { PlayerScore, ScoreSnapshot } from './types';

export const SNAPSHOT_RECORD_VERSION = 1;
/** 每隔多少份存一个完整关键帧（链越短，读取越快；越长越省空间）。 */
export const KEYFRAME_INTERVAL = 50;

/**
 * 成绩元组：[songId, type(0=SD,1=DX), difficultyIndex, achievement, dxScore, fc, fs, serverRating, ds]
 * fc / fs 缺省为空串，serverRating / ds 缺省为 null。
 * importedAt 不逐条存：同一次同步导入的成绩共用一个时间（score-import 一次 Date.now()），存在记录头上。
 */
export type ScoreTuple = [string, 0 | 1, number, number, number, string, string, number | null, number | null];

export interface StoredSnapshotRecord {
  v: number;
  id: string;
  syncedAt: number;
  recordCount: number;
  serverRating: number | null;
  /** 本份成绩的导入时间（整份共用）。 */
  importedAt: number;
  kind: 'key' | 'delta';
  /** delta 的基准快照（紧邻的更旧一份）。 */
  base?: string;
  /** key：完整成绩。 */
  scores?: ScoreTuple[];
  /** delta：新增或变化的成绩。 */
  upserts?: ScoreTuple[];
  /** delta：相对基准被移除的谱面 chartKey。 */
  removed?: string[];
}

/** 列表页与设置页只需要的元数据（不含成绩）。 */
export interface SnapshotMeta {
  id: string;
  syncedAt: number;
  recordCount: number;
  serverRating: number | null;
  kind: 'key' | 'delta';
  base?: string;
  /** 记录文件的字节数（UTF-8）。 */
  bytes: number;
}

export function snapshotChartKey(score: Pick<PlayerScore, 'type' | 'songId' | 'difficultyIndex'>): string {
  return `${score.type}:${score.songId}:${score.difficultyIndex}`;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function encodeScore(score: PlayerScore): ScoreTuple {
  return [
    String(score.songId),
    score.type === 'DX' ? 1 : 0,
    score.difficultyIndex,
    score.achievement,
    Number.isFinite(score.dxScore) ? score.dxScore : 0,
    score.fc ?? '',
    score.fs ?? '',
    finiteOrNull(score.serverRating),
    finiteOrNull(score.ds),
  ];
}

export function decodeScore(tuple: ScoreTuple, commonImportedAt: number): PlayerScore {
  const score: PlayerScore = {
    songId: tuple[0],
    type: tuple[1] === 1 ? 'DX' : 'SD',
    difficultyIndex: tuple[2],
    achievement: tuple[3],
    dxScore: tuple[4],
    importedAt: commonImportedAt,
  };
  if (tuple[5]) score.fc = tuple[5];
  if (tuple[6]) score.fs = tuple[6];
  if (tuple[7] !== null) score.serverRating = tuple[7];
  if (tuple[8] !== null) score.ds = tuple[8];
  return score;
}

function tupleChartKey(tuple: ScoreTuple): string {
  return `${tuple[1] === 1 ? 'DX' : 'SD'}:${tuple[0]}:${tuple[2]}`;
}

function mostCommonImportedAt(scores: PlayerScore[], fallback: number): number {
  const counts = new Map<number, number>();
  let best = fallback;
  let bestCount = 0;
  for (const score of scores) {
    const count = (counts.get(score.importedAt) ?? 0) + 1;
    counts.set(score.importedAt, count);
    if (count > bestCount) {
      best = score.importedAt;
      bestCount = count;
    }
  }
  return best;
}

function sameTuple(left: ScoreTuple, right: ScoreTuple): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

/**
 * 编码一份快照。base 为紧邻的更旧一份（已解码）；为 null 或 asKeyframe 时存完整关键帧。
 * 精简后丢失的字段：title / level / levelLabel / rate（展示时从曲库与达成率得到）。
 */
export function encodeSnapshot(snapshot: ScoreSnapshot, base: ScoreSnapshot | null, asKeyframe: boolean): StoredSnapshotRecord {
  const importedAt = mostCommonImportedAt(snapshot.scores, snapshot.syncedAt);
  const header = {
    v: SNAPSHOT_RECORD_VERSION,
    id: snapshot.id,
    syncedAt: snapshot.syncedAt,
    recordCount: snapshot.recordCount,
    serverRating: snapshot.serverRating,
    importedAt,
  };
  const tuples = snapshot.scores.map(encodeScore);
  if (!base || asKeyframe) return { ...header, kind: 'key', scores: tuples };

  const baseTuples = new Map<string, ScoreTuple>();
  for (const score of base.scores) baseTuples.set(snapshotChartKey(score), encodeScore(score));
  const upserts: ScoreTuple[] = [];
  const seen = new Set<string>();
  for (const tuple of tuples) {
    const key = tupleChartKey(tuple);
    seen.add(key);
    const previous = baseTuples.get(key);
    if (!previous || !sameTuple(previous, tuple)) upserts.push(tuple);
  }
  const removed = [...baseTuples.keys()].filter(key => !seen.has(key));
  return { ...header, kind: 'delta', base: base.id, upserts, removed };
}

/**
 * 由关键帧（或已解码的基准）+ 一条 delta 得到完整快照。成绩顺序为「基准顺序 + 新增在后」；
 * 沿用基准的成绩一律改用本份的 importedAt（与本份原始数据一致）。
 */
export function applySnapshotRecord(record: StoredSnapshotRecord, base: ScoreSnapshot | null): ScoreSnapshot {
  const meta = {
    id: record.id,
    syncedAt: record.syncedAt,
    recordCount: record.recordCount,
    serverRating: record.serverRating,
  };
  if (record.kind === 'key') {
    return { ...meta, scores: (record.scores ?? []).map(tuple => decodeScore(tuple, record.importedAt)) };
  }
  if (!base) throw new Error(`快照 ${record.id} 缺少基准 ${record.base ?? '?'}`);
  const byKey = new Map<string, PlayerScore>();
  for (const score of base.scores) byKey.set(snapshotChartKey(score), { ...score, importedAt: record.importedAt });
  for (const key of record.removed ?? []) byKey.delete(key);
  for (const tuple of record.upserts ?? []) byKey.set(tupleChartKey(tuple), decodeScore(tuple, record.importedAt));
  return { ...meta, scores: [...byKey.values()] };
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

export function serializeRecord(record: StoredSnapshotRecord): string {
  return JSON.stringify(record);
}

export function metaOf(record: StoredSnapshotRecord, bytes: number): SnapshotMeta {
  return {
    id: record.id,
    syncedAt: record.syncedAt,
    recordCount: record.recordCount,
    serverRating: record.serverRating,
    kind: record.kind,
    ...(record.base ? { base: record.base } : {}),
    bytes,
  };
}

function isTuple(value: unknown): value is ScoreTuple {
  return Array.isArray(value)
    && value.length >= 9
    && typeof value[0] === 'string'
    && (value[1] === 0 || value[1] === 1)
    && Number.isInteger(value[2])
    && typeof value[3] === 'number' && Number.isFinite(value[3])
    && typeof value[4] === 'number'
    && typeof value[5] === 'string'
    && typeof value[6] === 'string';
}

/** 校验外部（文件、备份）读入的记录；不合法返回 null。 */
export function parseSnapshotRecord(value: unknown): StoredSnapshotRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as StoredSnapshotRecord;
  if (record.v !== SNAPSHOT_RECORD_VERSION) return null;
  if (typeof record.id !== 'string' || !record.id) return null;
  if (!Number.isFinite(record.syncedAt) || !Number.isFinite(record.recordCount) || !Number.isFinite(record.importedAt)) return null;
  if (record.serverRating !== null && !Number.isFinite(record.serverRating)) return null;
  if (record.kind === 'key') {
    if (!Array.isArray(record.scores) || !record.scores.every(isTuple)) return null;
    return record;
  }
  if (record.kind === 'delta') {
    if (typeof record.base !== 'string' || !record.base) return null;
    if (!Array.isArray(record.upserts) || !record.upserts.every(isTuple)) return null;
    if (!Array.isArray(record.removed) || !record.removed.every(key => typeof key === 'string')) return null;
    return record;
  }
  return null;
}

/** 估算用：一份关键帧里每条成绩约占的字节（实测约 50–60 B，取保守值）。 */
export const ESTIMATED_BYTES_PER_SCORE = 60;
/** 估算用：没有实测增量时，单份增量的默认大小（一次同步通常只有几首到几十首变化）。 */
export const ESTIMATED_DELTA_BYTES = 2 * 1024;

/**
 * 估算保留 limit 份快照满载时的占用：每 KEYFRAME_INTERVAL 份一个关键帧 + 其余增量。
 * 关键帧与增量大小优先用本机已有快照的实测平均值。
 */
export function estimateSnapshotStorage(metas: SnapshotMeta[], limit: number, recordCount: number): number {
  const keys = metas.filter(meta => meta.kind === 'key');
  const deltas = metas.filter(meta => meta.kind === 'delta');
  const keyBytes = keys.length > 0
    ? keys.reduce((sum, meta) => sum + meta.bytes, 0) / keys.length
    : Math.max(1, recordCount) * ESTIMATED_BYTES_PER_SCORE + 200;
  const deltaBytes = deltas.length > 0
    ? deltas.reduce((sum, meta) => sum + meta.bytes, 0) / deltas.length
    : ESTIMATED_DELTA_BYTES;
  const count = Math.max(0, Math.floor(limit));
  const keyCount = Math.ceil(count / KEYFRAME_INTERVAL);
  return Math.round(keyCount * keyBytes + (count - keyCount) * deltaBytes);
}

/** 设置页用：字节数格式化。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

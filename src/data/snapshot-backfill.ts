/**
 * v1.20.0：从本机快照补录 Rating 历史与 B50 历史（纯函数部分）。
 * 每份快照是一次同步时的完整成绩，可以重算当时的 B50 总分；账号 Rating 用快照里保存的服务器值，
 * 缺失时用本地 B50 总分（与同步时记录的口径一致）。
 */
import type { MusicData, ScoreSnapshot } from './types';
import { buildB50HistoryRecord, type B50HistoryRecord } from './b50-history';
import type { RatingHistoryPoint } from './rating-history';

export const BACKFILL_DONE_STORAGE_KEY = 'maimate.snapshot-backfill.v1';

export function backfillFromSnapshot(snapshot: ScoreSnapshot, rawData: MusicData[]): { point: RatingHistoryPoint; record: B50HistoryRecord } {
  const record = buildB50HistoryRecord(rawData, snapshot.scores, snapshot.syncedAt, snapshot.serverRating, 'backfill');
  return {
    record,
    point: {
      at: new Date(snapshot.syncedAt).toISOString(),
      totalRating: snapshot.serverRating ?? record.total,
      b50Rating: record.total,
      songCount: snapshot.recordCount,
    },
  };
}

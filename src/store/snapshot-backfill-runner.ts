/**
 * v1.20.0：从本机快照补录 Rating 历史与 B50 历史。
 * 启动时自动跑一次（完成后写标记），Rating 历史页也可手动再跑（不会重复补同一时刻的点）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { BACKFILL_DONE_STORAGE_KEY, backfillFromSnapshot } from '../data/snapshot-backfill';
import type { B50HistoryRecord } from '../data/b50-history';
import type { RatingHistoryPoint } from '../data/rating-history';
import { useMusicStore } from './music-store';
import { useScoreStore } from './score-store';
import { useRatingHistoryStore } from './rating-history-store';
import { useB50HistoryStore } from './b50-history-store';

export interface BackfillResult {
  snapshots: number;
  ratingPoints: number;
  b50Records: number;
}

let running: Promise<BackfillResult> | null = null;
const yieldToUi = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export function runSnapshotBackfill(): Promise<BackfillResult> {
  if (!running) {
    running = (async () => {
      const rawData = useMusicStore.getState().rawData;
      if (rawData.length === 0) throw new Error('曲库尚未加载，请稍后再试');
      const score = useScoreStore.getState();
      const metas = [...score.snapshots].sort((left, right) => left.syncedAt - right.syncedAt);
      const points: RatingHistoryPoint[] = [];
      const records: B50HistoryRecord[] = [];
      for (const meta of metas) {
        try {
          const snapshot = await score.loadSnapshot(meta.id);
          const { point, record } = backfillFromSnapshot(snapshot, rawData);
          points.push(point);
          records.push(record);
        } catch {
          // 单份快照损坏时跳过。
        }
        await yieldToUi();
      }
      const ratingPoints = await useRatingHistoryStore.getState().mergeBackfill(points);
      const b50Records = await useB50HistoryStore.getState().addRecords(records);
      return { snapshots: metas.length, ratingPoints, b50Records };
    })().finally(() => {
      running = null;
    });
  }
  return running;
}

/** 启动时调用：未补录过且已有快照时跑一次。 */
export async function runSnapshotBackfillOnce(): Promise<BackfillResult | null> {
  if (await AsyncStorage.getItem(BACKFILL_DONE_STORAGE_KEY)) return null;
  if (useScoreStore.getState().snapshots.length === 0) {
    await AsyncStorage.setItem(BACKFILL_DONE_STORAGE_KEY, new Date().toISOString());
    return null;
  }
  const result = await runSnapshotBackfill();
  await AsyncStorage.setItem(BACKFILL_DONE_STORAGE_KEY, new Date().toISOString());
  return result;
}

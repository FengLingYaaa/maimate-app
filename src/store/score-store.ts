import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PlayerProfile, PlayerScore, ScoreChange, ScoreSnapshot, ScoreSyncState } from '../data/types';
import { CACHE_KEYS } from '../constants/game';
import { getChartKey } from '../data/bilibili-links';
import {
  deleteImportToken,
  extractImportToken,
  fetchImportedScores,
  readStoredImportToken,
  saveImportToken,
  validateImportToken,
} from '../api/score-import';
import { useSettingsStore } from './settings-store';
import { useMusicStore } from './music-store';
import { usePlanStore } from './plan-store';
import { findNewlyAchievedPlanEntryIds } from '../data/plan-auto-sink';
import { SNAPSHOT_LIMIT_MAX, normalizeSnapshotLimit } from '../data/settings-defaults';
import { getSnapshotRepository } from '../data/snapshot-fs';
import type { SnapshotMeta } from '../data/snapshot-codec';
import { computeB50 } from '../data/b50';
import { useRatingHistoryStore } from './rating-history-store';
import { useB50HistoryStore } from './b50-history-store';
import { SYNC_REPORT_STORAGE_KEY, buildSyncReport, parseSyncReport, type SyncReport } from '../data/sync-report';

interface StoredScorePayload {
  scores: PlayerScore[];
  sync: ScoreSyncState;
  profile?: PlayerProfile;
}

interface ScoreStore {
  scores: PlayerScore[];
  profile: PlayerProfile | null;
  sync: ScoreSyncState;
  /** v1.20.0：只保留快照元数据（新 → 旧）；完整成绩用 loadSnapshot 按需读取。 */
  snapshots: SnapshotMeta[];
  /** v1.20.0：快照文件总占用（字节）。 */
  snapshotBytes: number;
  /** v1.20.0：快照存储读写出错时的提示（不影响成绩同步）。 */
  snapshotError: string | null;
  changes: ScoreChange[];
  loaded: boolean;
  tokenConfigured: boolean;
  /** v1.19.0：最近一次成功同步的战报（只保留最新一次）。 */
  lastSyncReport: SyncReport | null;
  /** v1.19.0：B50 页未读横幅已读。 */
  markSyncReportSeen: () => Promise<void>;
  loadScores: () => Promise<void>;
  /** v1.13.0：删除指定快照（快照管理 UI 使用），持久化同步更新。 */
  deleteSnapshot: (snapshotId: string) => Promise<void>;
  /** v1.20.0：读取一份完整快照（沿增量链解码）。 */
  loadSnapshot: (snapshotId: string) => Promise<ScoreSnapshot>;
  /** v1.20.0：按当前设置裁剪快照数量。 */
  trimSnapshots: (limit: number) => Promise<void>;
  verifyAndSaveToken: (value: string) => Promise<void>;
  clearToken: () => Promise<void>;
  syncScores: () => Promise<void>;
  clearScores: () => Promise<void>;
}

const initialSync: ScoreSyncState = {
  status: 'idle',
  lastSyncedAt: null,
  recordCount: 0,
  serverRating: null,
  changedCount: 0,
  message: null,
};

function getErrorMessage(error: unknown): string {
  return error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message
    : '成绩同步失败，请稍后重试';
}

function sameScore(left: PlayerScore | undefined, right: PlayerScore | undefined): boolean {
  if (!left || !right) return left === right;
  return left.achievement === right.achievement
    && left.dxScore === right.dxScore
    && left.fc === right.fc
    && left.fs === right.fs
    && left.serverRating === right.serverRating;
}

function diffScores(previous: PlayerScore[], current: PlayerScore[], changedAt: number): ScoreChange[] {
  const previousMap = new Map(previous.map(score => [getChartKey(score.songId, score.type, score.difficultyIndex), score]));
  const currentMap = new Map(current.map(score => [getChartKey(score.songId, score.type, score.difficultyIndex), score]));
  const keys = new Set([...previousMap.keys(), ...currentMap.keys()]);
  return [...keys]
    .filter(key => !sameScore(previousMap.get(key), currentMap.get(key)))
    .map(chartKey => ({
      chartKey,
      previous: previousMap.get(chartKey) || null,
      current: currentMap.get(chartKey) || null,
      changedAt,
    }));
}

async function persistPayload(payload: StoredScorePayload): Promise<void> {
  await AsyncStorage.setItem(CACHE_KEYS.scoreData, JSON.stringify(payload));
}

export const useScoreStore = create<ScoreStore>((set, get) => ({
  scores: [],
  profile: null,
  sync: initialSync,
  snapshots: [],
  snapshotBytes: 0,
  snapshotError: null,
  changes: [],
  loaded: false,
  tokenConfigured: false,
  lastSyncReport: null,

  loadScores: async () => {
    let scores: PlayerScore[] = [];
    let sync = initialSync;
    let profile: PlayerProfile | null = null;
    let legacySnapshots: ScoreSnapshot[] | null = null;
    let changes: ScoreChange[] = [];
    try {
      const raw = await AsyncStorage.getItem(CACHE_KEYS.scoreData);
      if (raw) {
        const payload = JSON.parse(raw) as Partial<StoredScorePayload>;
        if (Array.isArray(payload.scores)) scores = payload.scores as PlayerScore[];
        if (payload.sync && typeof payload.sync === 'object') sync = { ...initialSync, ...payload.sync, changedCount: Number(payload.sync.changedCount) || 0 };
        if (payload.profile && typeof payload.profile === 'object') profile = payload.profile as PlayerProfile;
      }
      // v1.20.0：旧版快照整体存在 AsyncStorage 键里；读到即迁移到文件仓库（备份恢复旧格式也走这里）。
      const snapshotsRaw = await AsyncStorage.getItem(CACHE_KEYS.scoreSnapshots);
      if (snapshotsRaw) {
        const parsed = JSON.parse(snapshotsRaw);
        legacySnapshots = Array.isArray(parsed) ? parsed as ScoreSnapshot[] : [];
      }
      const changesRaw = await AsyncStorage.getItem(CACHE_KEYS.scoreChanges);
      if (changesRaw) {
        const parsed = JSON.parse(changesRaw);
        if (Array.isArray(parsed)) changes = parsed as ScoreChange[];
      }
    } catch {
      scores = [];
      sync = { ...initialSync, message: '本地成绩缓存无法读取' };
      changes = [];
    }

    let snapshots: SnapshotMeta[] = [];
    let snapshotBytes = 0;
    let snapshotError: string | null = null;
    try {
      const repository = getSnapshotRepository();
      if (legacySnapshots) {
        // 迁移时不按当前设置裁剪（设置可能尚未加载），下次同步再按设置裁剪。
        await repository.replaceWithSnapshots(legacySnapshots, SNAPSHOT_LIMIT_MAX);
        await AsyncStorage.removeItem(CACHE_KEYS.scoreSnapshots);
      }
      snapshots = await repository.load();
      snapshotBytes = repository.totalBytes();
    } catch (error) {
      snapshotError = `快照读取失败：${getErrorMessage(error)}`;
    }

    let lastSyncReport: SyncReport | null = null;
    try {
      lastSyncReport = parseSyncReport(await AsyncStorage.getItem(SYNC_REPORT_STORAGE_KEY));
    } catch {
      lastSyncReport = null;
    }

    let tokenConfigured = false;
    try {
      tokenConfigured = Boolean(await readStoredImportToken());
    } catch {
      tokenConfigured = false;
    }
    set({ scores, profile, sync, snapshots, snapshotBytes, snapshotError, changes, tokenConfigured, lastSyncReport, loaded: true });
  },

  verifyAndSaveToken: async value => {
    const token = extractImportToken(value);
    await validateImportToken(token);
    await saveImportToken(token);
    set({ tokenConfigured: true });
  },

  clearToken: async () => {
    await deleteImportToken();
    set({ tokenConfigured: false });
  },

  syncScores: async () => {
    const token = await readStoredImportToken();
    if (!token) {
      set({ sync: { ...get().sync, status: 'invalid', message: '请先保存并验证 Token' } });
      return;
    }

    set({ sync: { ...get().sync, status: 'syncing', message: null } });
    try {
      const result = await fetchImportedScores(token);
      const syncedAt = Date.now();
      const previousScores = get().scores;
      const previousServerRating = get().sync.serverRating;
      const changed = diffScores(previousScores, result.scores, syncedAt);
      const snapshot: ScoreSnapshot = {
        id: `snapshot-${syncedAt}`,
        syncedAt,
        recordCount: result.scores.length,
        serverRating: result.serverRating,
        scores: result.scores,
      };
      // v1.15.0：快照保留数量由设置驱动。v1.20.0：默认 500，存文件（精简 + 增量）。
      const snapshotLimit = normalizeSnapshotLimit(useSettingsStore.getState().settings.snapshotLimit);
      const changes = [...changed, ...get().changes].slice(0, 120);
      const sync: ScoreSyncState = {
        status: 'success',
        lastSyncedAt: syncedAt,
        recordCount: result.scores.length,
        serverRating: result.serverRating,
        changedCount: changed.length,
        message: null,
      };
      const payload: StoredScorePayload = { scores: result.scores, sync, profile: result.profile };
      await persistPayload(payload);
      let snapshots = get().snapshots;
      let snapshotBytes = get().snapshotBytes;
      let snapshotError: string | null = null;
      try {
        const repository = getSnapshotRepository();
        snapshots = await repository.add(snapshot, snapshotLimit);
        snapshotBytes = repository.totalBytes();
      } catch (error) {
        // 快照只是附加记录：写失败不让同步失败。
        snapshotError = `快照保存失败：${getErrorMessage(error)}`;
      }
      await AsyncStorage.setItem(CACHE_KEYS.scoreChanges, JSON.stringify(changes));
      // v1.19.0：本次同步战报（失败不影响同步结果）。首次同步只建立基线。
      let lastSyncReport: SyncReport | null = get().lastSyncReport;
      try {
        lastSyncReport = buildSyncReport({
          rawData: useMusicStore.getState().rawData,
          previousScores,
          currentScores: result.scores,
          previousServerRating: previousScores.length > 0 ? previousServerRating : null,
          currentServerRating: result.serverRating,
          syncedAt,
        });
        await AsyncStorage.setItem(SYNC_REPORT_STORAGE_KEY, JSON.stringify(lastSyncReport));
      } catch {
        // 战报只是附加信息。
      }
      set({ scores: result.scores, profile: result.profile, sync, snapshots, snapshotBytes, snapshotError, changes, tokenConfigured: true, lastSyncReport });
      // v1.18.0：同步成功（同时保存快照）时记录一个 Rating 历史点；记录失败不影响同步结果。
      try {
        const b50Rating = computeB50(useMusicStore.getState().rawData, result.scores).total;
        await useRatingHistoryStore.getState().record({
          at: new Date(syncedAt).toISOString(),
          totalRating: result.serverRating ?? b50Rating,
          b50Rating,
          songCount: result.scores.length,
        });
      } catch {
        // 历史记录只是附加信息，失败时静默跳过。
      }
      // v1.20.0：同时保存这次的 B50（与上一份相同不重复存）。
      try {
        await useB50HistoryStore.getState().recordSync(useMusicStore.getState().rawData, result.scores, syncedAt, result.serverRating);
      } catch {
        // B50 历史只是附加信息。
      }
      // v1.16.2：同步后把「新达标」的计划条目沉底（设置可关）。
      // 判定：计划条目设了目标分，且该谱面成绩从 <目标 变为 ≥目标。
      if (useSettingsStore.getState().settings.autoSinkAchieved) {
        const planState = usePlanStore.getState();
        const musicRawData = useMusicStore.getState().rawData;
        // Only inspect this sync's transition diff; stored historical changes must never replay the move.
        const sunkIds = findNewlyAchievedPlanEntryIds(planState.entries, changed, musicRawData, result.scores);
        if (sunkIds.length > 0) planState.sinkAchievedEntries(sunkIds);
      }
    } catch (error) {
      const message = getErrorMessage(error);
      const status = error && typeof error === 'object' && 'kind' in error && error.kind === 'invalid-token'
        ? 'invalid'
        : 'error';
      set({ sync: { ...get().sync, status, message } });
    }
  },

  clearScores: async () => {
    await AsyncStorage.multiRemove([CACHE_KEYS.scoreData, CACHE_KEYS.scoreSnapshots, CACHE_KEYS.scoreChanges, SYNC_REPORT_STORAGE_KEY]);
    try {
      await getSnapshotRepository().clear();
    } catch {
      // 文件删除失败时下次启动仍会读到，用户可在快照页逐个删除。
    }
    set({ scores: [], profile: null, sync: initialSync, snapshots: [], snapshotBytes: 0, changes: [], lastSyncReport: null });
  },

  markSyncReportSeen: async () => {
    const report = get().lastSyncReport;
    if (!report || report.seen) return;
    const next = { ...report, seen: true };
    set({ lastSyncReport: next });
    try {
      await AsyncStorage.setItem(SYNC_REPORT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 已读状态写失败无妨。
    }
  },

  deleteSnapshot: async snapshotId => {
    const repository = getSnapshotRepository();
    const snapshots = await repository.remove(snapshotId);
    set({ snapshots, snapshotBytes: repository.totalBytes() });
  },

  loadSnapshot: async snapshotId => getSnapshotRepository().get(snapshotId),

  trimSnapshots: async limit => {
    const repository = getSnapshotRepository();
    const snapshots = await repository.trimTo(normalizeSnapshotLimit(limit));
    set({ snapshots, snapshotBytes: repository.totalBytes() });
  },
}));

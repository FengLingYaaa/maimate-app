/**
 * v1.20.0：B50 历史 store。元数据常驻内存，单份记录按需读文件。
 */
import { create } from 'zustand';
import { getB50HistoryRepository } from '../data/snapshot-fs';
import { buildB50HistoryRecord, type B50HistoryMeta, type B50HistoryRecord } from '../data/b50-history';
import type { MusicData, PlayerScore } from '../data/types';

interface B50HistoryState {
  items: B50HistoryMeta[];
  loaded: boolean;
  load: () => Promise<void>;
  /** 同步成功后调用；与上一份相同不写。 */
  recordSync: (rawData: MusicData[], scores: PlayerScore[], atMs: number, serverRating: number | null) => Promise<boolean>;
  /** 补录：批量写入，返回写入份数。 */
  addRecords: (records: B50HistoryRecord[]) => Promise<number>;
  get: (id: string) => Promise<B50HistoryRecord>;
  replaceAll: (records: B50HistoryRecord[]) => Promise<void>;
  clear: () => Promise<void>;
}

export const useB50HistoryStore = create<B50HistoryState>((set) => ({
  items: [],
  loaded: false,

  load: async () => {
    try {
      const items = await getB50HistoryRepository().load();
      set({ items, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },

  recordSync: async (rawData, scores, atMs, serverRating) => {
    if (rawData.length === 0 || scores.length === 0) return false;
    const repository = getB50HistoryRepository();
    const added = await repository.add(buildB50HistoryRecord(rawData, scores, atMs, serverRating, 'sync'));
    set({ items: repository.list(), loaded: true });
    return added;
  },

  addRecords: async records => {
    const repository = getB50HistoryRepository();
    const added = await repository.addMany(records);
    set({ items: repository.list(), loaded: true });
    return added;
  },

  get: async id => getB50HistoryRepository().get(id),

  replaceAll: async records => {
    const repository = getB50HistoryRepository();
    await repository.replaceAll(records);
    set({ items: repository.list(), loaded: true });
  },

  clear: async () => {
    await getB50HistoryRepository().clear();
    set({ items: [] });
  },
}));

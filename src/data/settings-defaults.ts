import type { AppSettings, DetailBoardConfig, DetailBoardId } from './types';

/** v1.17.2：详情页四个板块默认全部展开，用户的已有配置仍由 mergeDetailBoards 保留。 */
export const DEFAULT_DETAIL_BOARDS: Record<DetailBoardId, DetailBoardConfig> = {
  rating: { order: 0, collapsed: false },
  achievement: { order: 1, collapsed: false },
  bilibili: { order: 2, collapsed: false },
  platform: { order: 3, collapsed: false },
};

export const DETAIL_BOARD_LABELS: Record<DetailBoardId, string> = {
  rating: 'DX Rating 预估',
  achievement: '完成率损失',
  bilibili: 'B 站搜索 / 手元',
  platform: '音乐平台搜索',
};

export const DEFAULT_SETTINGS: AppSettings = {
  showChinaVersion: true,
  defaultSort: { mode: 'relevance', difficultyIndex: 3 },
  showProjectedRating: true,
  defaultMusicPlatform: 'netease',
  musicAppSearchFirst: true,
  detailBoards: DEFAULT_DETAIL_BOARDS,
  /** v1.15.0：快照默认保留 20 份（v1.13–v1.14 为 6），上限 1000。v1.20.0：改存文件后默认 500。 */
  snapshotLimit: 500,
  autoSinkAchieved: true,
};

/** 快照保留数量的合法范围（v1.15.0 起默认 20，用户可设至多 1000）。 */
export const SNAPSHOT_LIMIT_MIN = 1;
export const SNAPSHOT_LIMIT_MAX = 1000;

/** v1.20.0 之前的默认值；设置里是这个值且未标记手动修改时，视为默认并升级到新默认。 */
export const LEGACY_DEFAULT_SNAPSHOT_LIMIT = 20;

/** 读取已保存设置时的快照上限：旧默认（20，未手动改过）升级为新默认 500，其余保持用户的值。 */
export function resolveStoredSnapshotLimit(parsed: { snapshotLimit?: unknown; snapshotLimitCustomized?: unknown } | undefined): number {
  if (!parsed || parsed.snapshotLimit === undefined) return DEFAULT_SETTINGS.snapshotLimit;
  const value = normalizeSnapshotLimit(parsed.snapshotLimit);
  if (value === LEGACY_DEFAULT_SNAPSHOT_LIMIT && parsed.snapshotLimitCustomized !== true) return DEFAULT_SETTINGS.snapshotLimit;
  return value;
}

/** 归一化用户输入的快照上限：非法/越界回退默认或边界值。 */
export function normalizeSnapshotLimit(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_SETTINGS.snapshotLimit;
  const rounded = Math.round(parsed);
  if (rounded < SNAPSHOT_LIMIT_MIN) return SNAPSHOT_LIMIT_MIN;
  if (rounded > SNAPSHOT_LIMIT_MAX) return SNAPSHOT_LIMIT_MAX;
  return rounded;
}

/** 合并外部/备份中的板块配置：逐板块补齐缺失字段，未知字段忽略。 */
export function mergeDetailBoards(parsed: Partial<AppSettings> | undefined): Record<DetailBoardId, DetailBoardConfig> {
  const result = {} as Record<DetailBoardId, DetailBoardConfig>;
  for (const id of Object.keys(DEFAULT_DETAIL_BOARDS) as DetailBoardId[]) {
    result[id] = { ...DEFAULT_DETAIL_BOARDS[id], ...(parsed?.detailBoards?.[id] || {}) };
  }
  return result;
}

/**
 * v1.20.0 快照存储回归：精简 + 增量编码、文件仓库（内存 FS）、迁移、裁剪、删除、备份。
 * 用真实曲库 fixture 生成 1000 条成绩，模拟 520 次同步（每次少量成绩变化）。
 */
import fixture from './fixtures/music-data.json';
import type { MusicData, PlayerScore, ScoreSnapshot } from '../src/data/types';
import {
  KEYFRAME_INTERVAL,
  applySnapshotRecord,
  encodeSnapshot,
  estimateSnapshotStorage,
  utf8Length,
} from '../src/data/snapshot-codec';
import { SnapshotRepository, createMemoryFs, validateSnapshotArchive } from '../src/data/snapshot-repository';
import { DEFAULT_SETTINGS, resolveStoredSnapshotLimit } from '../src/data/settings-defaults';
import { buildBackup, buildRestorePairs, parseAndValidateBackup, serializeBackup, type BackupData } from '../src/data/backup';

const songs = fixture as unknown as MusicData[];

/** 不依赖 @types/node 的最小断言（tsc 也检查 scripts/）。 */
const assert = {
  ok(condition: unknown, message = 'assertion failed'): void {
    if (!condition) throw new Error(message);
  },
  equal(actual: unknown, expected: unknown, message = ''): void {
    if (actual !== expected) throw new Error(`${message} — expected ${String(expected)}, got ${String(actual)}`);
  },
  deepEqual(actual: unknown, expected: unknown, message = 'deepEqual failed'): void {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(message);
  },
};
let seed = 20261209;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

function baseScores(importedAt: number): PlayerScore[] {
  const scores: PlayerScore[] = [];
  for (const music of songs) {
    for (let difficultyIndex = 0; difficultyIndex < music.charts.length && scores.length < 1000; difficultyIndex += 1) {
      if (random() < 0.35) continue;
      scores.push({
        songId: music.id, type: music.type, difficultyIndex,
        achievement: Math.round((90 + random() * 10.5) * 10000) / 10000,
        dxScore: Math.round(random() * 3000),
        title: music.title, ds: music.ds[difficultyIndex], level: music.level[difficultyIndex], levelLabel: 'Master', rate: 'sss',
        fc: random() < 0.3 ? 'fc' : undefined, fs: random() < 0.1 ? 'fs' : undefined,
        serverRating: Math.round(random() * 330), importedAt,
      });
    }
    if (scores.length >= 1000) break;
  }
  return scores;
}

function nextSnapshot(previous: ScoreSnapshot, at: number): ScoreSnapshot {
  const scores = previous.scores.map(score => ({ ...score, importedAt: at }));
  const changes = 1 + Math.floor(random() * 15);
  for (let index = 0; index < changes; index += 1) {
    const target = scores[Math.floor(random() * scores.length)];
    target.achievement = Math.min(101, Math.round((target.achievement + random()) * 10000) / 10000);
    target.serverRating = (target.serverRating ?? 0) + 1;
  }
  if (random() < 0.2) scores.pop();
  return { id: `snapshot-${at}`, syncedAt: at, recordCount: scores.length, serverRating: (previous.serverRating ?? 15000) + 1, scores };
}

/** 精简会丢掉 title/level/levelLabel/rate；比较时只看保留字段。 */
function essential(snapshot: ScoreSnapshot) {
  const keyOf = (score: PlayerScore) => `${score.type}:${score.songId}:${score.difficultyIndex}`;
  return {
    meta: [snapshot.id, snapshot.syncedAt, snapshot.recordCount, snapshot.serverRating],
    scores: [...snapshot.scores].sort((a, b) => keyOf(a).localeCompare(keyOf(b))).map(score => [
      keyOf(score), score.achievement, score.dxScore, score.fc ?? '', score.fs ?? '', score.serverRating ?? null, score.ds ?? null, score.importedAt,
    ]),
  };
}

function pass(label: string, detail = '') {
  console.log(`PASS ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const start = Date.UTC(2026, 0, 1);
  const history: ScoreSnapshot[] = [];
  let current: ScoreSnapshot = { id: `snapshot-${start}`, syncedAt: start, recordCount: 1000, serverRating: 15000, scores: baseScores(start) };
  history.push(current);
  for (let index = 1; index < 520; index += 1) {
    current = nextSnapshot(current, start + index * 3600_000);
    history.push(current);
  }

  // 编码大小。
  const legacyBytes = utf8Length(JSON.stringify(history[0]));
  const key = encodeSnapshot(history[0], null, true);
  const keyBytes = utf8Length(JSON.stringify(key));
  const delta = encodeSnapshot(history[1], history[0], false);
  const deltaBytes = utf8Length(JSON.stringify(delta));
  assert.ok(keyBytes < legacyBytes * 0.5, 'keyframe is under half of the legacy size');
  assert.ok(deltaBytes < 3000, 'a small sync delta stays small');
  pass('精简关键帧', `1000 条：旧格式 ${(legacyBytes / 1024).toFixed(0)} KB → ${(keyBytes / 1024).toFixed(0)} KB；增量 ${deltaBytes} B`);
  assert.deepEqual(essential(applySnapshotRecord(delta, history[0])), essential(history[1]));
  pass('增量解码与原数据一致');

  // 仓库：逐次 add，limit 500。
  const fs = createMemoryFs();
  const repository = new SnapshotRepository(fs, 'mem://snapshots/');
  for (const snapshot of history) await repository.add(snapshot, 500);
  const metas = repository.list();
  assert.equal(metas.length, 500);
  assert.equal(metas[0].id, history[history.length - 1].id);
  assert.equal(metas[metas.length - 1].kind, 'key', 'oldest kept snapshot is a keyframe after trimming');
  let run = 0;
  for (let index = metas.length - 1; index >= 0; index -= 1) {
    run = metas[index].kind === 'key' ? 0 : run + 1;
    assert.ok(run < KEYFRAME_INTERVAL, 'chain length stays under the keyframe interval');
    if (metas[index].kind === 'delta') assert.equal(metas[index].base, metas[index + 1].id, 'delta base is the next older snapshot');
  }
  const total = repository.totalBytes();
  assert.ok(total < 10 * 1024 * 1024, '500 snapshots stay under 10 MB');
  pass('500 份满载占用', `${(total / 1024 / 1024).toFixed(2)} MB（关键帧 ${metas.filter(m => m.kind === 'key').length} 个）；旧格式约 ${(legacyBytes * 500 / 1024 / 1024).toFixed(0)} MB`);
  const estimate = estimateSnapshotStorage(metas, 500, 1000);
  assert.ok(Math.abs(estimate - total) / total < 0.25, 'estimate is within 25%');
  pass('设置页满载估算', `估算 ${(estimate / 1024 / 1024).toFixed(2)} MB`);

  const byId = new Map(history.map(snapshot => [snapshot.id, snapshot]));
  for (const index of [0, 1, 37, 49, 50, 51, 250, 498, 499]) {
    const fresh = new SnapshotRepository(fs, 'mem://snapshots/');
    const decoded = await fresh.get(metas[index].id);
    assert.deepEqual(essential(decoded), essential(byId.get(metas[index].id)!));
  }
  pass('重新打开仓库后任意一份解码一致');

  // 删除中间一份（某个 delta 的基准）。
  const victim = metas[120];
  const newerId = metas[119].id;
  await repository.remove(victim.id);
  const afterRemove = repository.list();
  assert.equal(afterRemove.length, 499);
  assert.ok(!afterRemove.some(meta => meta.id === victim.id));
  const reopened = new SnapshotRepository(fs, 'mem://snapshots/');
  assert.deepEqual(essential(await reopened.get(newerId)), essential(byId.get(newerId)!));
  assert.deepEqual(essential(await reopened.get(afterRemove[0].id)), essential(byId.get(afterRemove[0].id)!));
  pass('删除中间快照后，依赖它的快照重新编码且解码一致');

  // 删除关键帧。
  const keyIndex = afterRemove.findIndex((meta, index) => meta.kind === 'key' && index > 0 && index < afterRemove.length - 1);
  const keyNewer = afterRemove[keyIndex - 1].id;
  await repository.remove(afterRemove[keyIndex].id);
  assert.deepEqual(essential(await new SnapshotRepository(fs, 'mem://snapshots/').get(keyNewer)), essential(byId.get(keyNewer)!));
  pass('删除关键帧后链仍完整');

  // 裁剪到 20 份。
  await repository.trimTo(20);
  const trimmed = repository.list();
  assert.equal(trimmed.length, 20);
  assert.equal(trimmed[19].kind, 'key');
  assert.equal(fs.files.size, 21, 'only 20 record files plus the index remain');
  assert.deepEqual(essential(await new SnapshotRepository(fs, 'mem://snapshots/').get(trimmed[19].id)), essential(byId.get(trimmed[19].id)!));
  pass('调低上限立即裁剪，删除多余文件');

  // 旧版 AsyncStorage 数组迁移（新 → 旧，乱序也可）。
  const legacy = history.slice(-25).reverse();
  const migrated = new SnapshotRepository(createMemoryFs(), 'mem://m/');
  const migratedMetas = await migrated.replaceWithSnapshots(legacy, 1000);
  assert.equal(migratedMetas.length, 25);
  assert.equal(migratedMetas[0].id, history[history.length - 1].id);
  assert.deepEqual(essential(await migrated.get(migratedMetas[12].id)), essential(byId.get(migratedMetas[12].id)!));
  pass('旧版快照迁移为文件（25 份）');

  // 备份归档：导出 → 校验 → 导入。
  const archive = await migrated.exportArchive();
  const validated = validateSnapshotArchive(JSON.parse(JSON.stringify(archive)));
  assert.equal(validated.length, 25);
  const broken = JSON.parse(JSON.stringify(archive));
  broken.records.splice(5, 1);
  assert.equal(validateSnapshotArchive(broken).length, 19, 'older records stay; the 5 newer deltas that depend on the gap are dropped');
  const restored = new SnapshotRepository(createMemoryFs(), 'mem://r/');
  assert.equal(await restored.importArchive(archive, 500), 25);
  assert.deepEqual(essential(await restored.get(archive.records[3].id)), essential(byId.get(archive.records[3].id)!));
  pass('备份归档往返一致；链断裂的记录被丢弃');

  // 设置默认值。
  assert.equal(DEFAULT_SETTINGS.snapshotLimit, 500);
  assert.equal(resolveStoredSnapshotLimit({ snapshotLimit: 20 }), 500);
  assert.equal(resolveStoredSnapshotLimit({ snapshotLimit: 20, snapshotLimitCustomized: true }), 20);
  assert.equal(resolveStoredSnapshotLimit({ snapshotLimit: 80 }), 80);
  assert.equal(resolveStoredSnapshotLimit(undefined), 500);
  pass('旧默认 20 升级为 500，手动设置过的保持');

  // 备份文件：带 snapshotArchive 时恢复不写旧键；不带时写旧键（启动迁移）。
  const data: BackupData = {
    settings: DEFAULT_SETTINGS,
    plan: { entries: [], graveyard: [] },
    scores: { scores: [], profile: null, sync: { status: 'idle', lastSyncedAt: null, recordCount: 0, serverRating: null, changedCount: 0, message: null }, snapshots: legacy.slice(0, 3), changes: [] },
    bilibiliLinks: [],
    fortuneSeed: null,
    snapshotArchive: archive,
  };
  const text = serializeBackup(buildBackup(data, '1.20.0', 'android'));
  const parsed = parseAndValidateBackup(text);
  assert.equal(parsed.summary.snapshots, 25);
  assert.equal(parsed.backup.data.snapshotArchive?.records.length, 25);
  const keys = { planData: 'p', planGraveyard: 'g', settings: 's', scoreData: 'd', scoreSnapshots: 'snap', scoreChanges: 'c', bilibiliLinks: 'b', fortuneSeed: 'f', ratingHistory: 'r', customAliases: 'a' };
  assert.ok(!buildRestorePairs(parsed.backup, keys).some(([key]) => key === 'snap'));
  const { snapshotArchive: _archive, ...legacyData } = data;
  const legacyParsed = parseAndValidateBackup(serializeBackup(buildBackup(legacyData, '1.19.0', 'android')));
  assert.equal(legacyParsed.summary.snapshots, 3);
  assert.ok(buildRestorePairs(legacyParsed.backup, keys).some(([key]) => key === 'snap'));
  pass('备份：新格式携带全部快照，旧格式仍可恢复');
  pass('备份体积', `25 份快照的备份 ${(utf8Length(text) / 1024).toFixed(0)} KB`);

  console.log('\nsnapshot-storage-check: all passed');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});

/**
 * v1.20.0 回归：历史 B50（保存、去重、对比、文件仓库、备份）与从快照补录 Rating 历史。
 */
import fixture from './fixtures/music-data.json';
import type { MusicData, PlayerScore, ScoreSnapshot } from '../src/data/types';
import { computeB50 } from '../src/data/b50';
import {
  B50HistoryRepository,
  buildB50HistoryRecord,
  compareB50Records,
  expandB50Record,
  sameB50,
} from '../src/data/b50-history';
import { createMemoryFs } from '../src/data/snapshot-repository';
import { backfillFromSnapshot } from '../src/data/snapshot-backfill';
import { mergeBackfillPoints, type RatingHistoryPoint } from '../src/data/rating-history';
import { DEFAULT_SETTINGS } from '../src/data/settings-defaults';
import { buildBackup, parseAndValidateBackup, serializeBackup, type BackupData } from '../src/data/backup';

const songs = fixture as unknown as MusicData[];
let failures = 0;
function expect(condition: boolean, label: string, detail = ''): void {
  if (condition) console.log(`PASS ${label}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

// 成绩：每首歌的最高难度给一个达成率。
const scores: PlayerScore[] = songs.slice(0, 400).map((music, index) => ({
  songId: music.id, type: music.type, difficultyIndex: music.charts.length - 1,
  achievement: 97 + (index % 40) / 10, dxScore: 1000, importedAt: 1,
}));
const at1 = Date.UTC(2026, 10, 1, 12);
const at2 = Date.UTC(2026, 10, 2, 12);
const record1 = buildB50HistoryRecord(songs, scores, at1, 15000, 'sync');
expect(record1.entries.length === computeB50(songs, scores).entries.length && record1.total === computeB50(songs, scores).total, '保存 B50 总分与 50 首', `${record1.total} / ${record1.entries.length} 首`);
expect(JSON.stringify(record1).length < 4000, '单份体积', `${JSON.stringify(record1).length} B`);
const same = buildB50HistoryRecord(songs, scores.map(score => ({ ...score })), at2, 15000, 'sync');
expect(sameB50(record1, same), '成绩没变 → 判定相同（不重复存）');

// 改：把 B50 外的一首推到很高 → 新进；B50 内一首提分。
const b50Keys = new Set(record1.entries.map(tuple => `${tuple[0]}:${tuple[2]}`));
const dsOf = (score: PlayerScore) => songs.find(music => music.id === score.songId && music.type === score.type)?.ds[score.difficultyIndex] ?? 0;
// B50 外定数最高的一首推到 101%，一定能挤进 B35。
const outside = scores
  .map((score, index) => ({ index, ds: dsOf(score), inB50: b50Keys.has(`${score.songId}:${score.difficultyIndex}`) }))
  .filter(item => !item.inB50)
  .sort((a, b) => b.ds - a.ds)[0].index;
const inside = scores.findIndex(score => b50Keys.has(`${score.songId}:${score.difficultyIndex}`) && score.achievement < 100);
const improvedScores = scores.map((score, index) => index === outside ? { ...score, achievement: 101 } : index === inside ? { ...score, achievement: 100.5 } : score);
const record2 = buildB50HistoryRecord(songs, improvedScores, at2, 15020, 'sync');
const comparison = compareB50Records(record1, record2, songs);
expect(!sameB50(record1, record2), '成绩变化 → 判定不同');
expect(comparison.entered.some(entry => entry.songId === scores[outside].songId), '对比：新进 B50', comparison.entered.map(entry => entry.title).join(' / '));
expect(comparison.left.length === comparison.entered.length && comparison.left.length > 0, '对比：掉出数量等于新进数量（池已满）', `${comparison.left.length}`);
expect(comparison.improved.some(entry => entry.songId === scores[inside].songId && entry.ratingDelta > 0), '对比：B50 内提升');
expect(comparison.totalDelta === record2.total - record1.total && comparison.totalDelta > 0, '对比：总分变化', `+${comparison.totalDelta}`);
const expanded = expandB50Record(record2, songs);
expect(expanded.newEntries.length + expanded.oldEntries.length === record2.entries.length && expanded.oldEntries[0].poolRank === 1, '展开：按池编号');
expect(expanded.oldEntries.every(entry => !entry.title.startsWith('曲目 ')), '展开：曲名从曲库取');

async function repositoryChecks() {
  const fs = createMemoryFs();
  const repository = new B50HistoryRepository(fs, 'mem://b50/');
  expect(await repository.add(record1), '仓库：写入第一份');
  expect(!(await repository.add(same)), '仓库：与上一份相同跳过');
  expect(await repository.add(record2), '仓库：变化后写入');
  expect(!(await repository.add(record2)), '仓库：同一时刻不重复');
  const reopened = new B50HistoryRepository(fs, 'mem://b50/');
  const items = await reopened.load();
  expect(items.length === 2 && items[0].id === record2.id, '仓库：重新打开，新 → 旧', items.map(item => item.at).join(', '));
  expect((await reopened.get(record1.id)).total === record1.total, '仓库：按需读取单份');
  // 补录比已有记录更早的一份。
  const older = buildB50HistoryRecord(songs, scores.slice(0, 300), Date.UTC(2026, 9, 1), 14800, 'backfill');
  expect(await reopened.addMany([older, record1]) === 1, '补录：更早的一份写入、已有时刻跳过');
  expect(reopened.list()[2].source === 'backfill', '补录记录标注来源');

  // 备份往返。
  const data: BackupData = {
    settings: DEFAULT_SETTINGS,
    plan: { entries: [], graveyard: [] },
    scores: { scores: [], profile: null, sync: { status: 'idle', lastSyncedAt: null, recordCount: 0, serverRating: null, changedCount: 0, message: null }, snapshots: [], changes: [] },
    bilibiliLinks: [],
    fortuneSeed: null,
    b50History: await reopened.exportAll(),
  };
  const parsed = parseAndValidateBackup(serializeBackup(buildBackup(data, '1.20.0', 'android')));
  expect(parsed.summary.b50History === 3 && parsed.backup.data.b50History?.[0].id === record2.id, '备份：历史 B50 往返');
  const { b50History: _ignored, ...legacy } = data;
  expect(parseAndValidateBackup(serializeBackup(buildBackup(legacy, '1.19.0', 'android'))).summary.b50History === null, '备份：旧备份不含历史 B50（恢复时保留本机）');
}

function backfillChecks() {
  const snapshot: ScoreSnapshot = { id: `snapshot-${at1}`, syncedAt: at1, recordCount: scores.length, serverRating: 15000, scores };
  const { point, record } = backfillFromSnapshot(snapshot, songs);
  expect(point.at === new Date(at1).toISOString() && point.totalRating === 15000 && point.b50Rating === record.total, '快照 → Rating 点（账号 Rating 用快照里的服务器值）');
  const noServer = backfillFromSnapshot({ ...snapshot, serverRating: null }, songs);
  expect(noServer.point.totalRating === noServer.record.total, '服务器值缺失时用本地 B50');

  const day = (d: number, h: number) => new Date(Date.UTC(2026, 10, d, h)).toISOString();
  const existing: RatingHistoryPoint[] = [{ at: day(5, 3), totalRating: 15100, b50Rating: 15100, songCount: 400 }];
  const candidates: RatingHistoryPoint[] = [
    { at: day(1, 3), totalRating: 15000, b50Rating: 15000, songCount: 400 },
    { at: day(1, 5), totalRating: 15000, b50Rating: 15000, songCount: 400 },
    { at: day(2, 3), totalRating: 15040, b50Rating: 15040, songCount: 400 },
    { at: day(5, 3), totalRating: 99999, b50Rating: 99999, songCount: 400 },
  ];
  const merged = mergeBackfillPoints(existing, candidates);
  expect(merged.added === 2, '补录：同一天 Rating 没变的点、已有时刻的点都跳过', `补进 ${merged.added} 个`);
  expect(merged.points.find(item => item.at === day(5, 3))?.totalRating === 15100, '补录不覆盖已有点');
  expect(merged.points.map(item => item.at).join() === [day(1, 3), day(2, 3), day(5, 3)].join(), '补录后按时间排序');
  expect(mergeBackfillPoints(merged.points, candidates).added === 0, '重复补录不会再加点');
}

backfillChecks();
repositoryChecks().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} 项失败`);
    process.exit(1);
  }
  console.log('\nb50-history-check: all passed');
}).catch(error => {
  console.error(error);
  process.exit(1);
});

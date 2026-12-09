/**
 * v1.20.0 拍照识别会话回归。
 *  1) 复现旧守卫：读闭包旧 imageUris 时，新图结果被丢弃（结果区为空）；
 *  2) 新守卫：新图结果写入；识别期间删除的图、已清空/关闭会话的迟到结果被丢弃；
 *  3) 缩略图先加入、不重复、不超过上限；
 *  4) 用户反馈截图的 OCR 文字：成绩界面标签行被过滤，第 1 名为曲名、高置信度，不再混入 BREAK 误撞；
 *  5) 剪枝不改结果，且匹配耗时大幅下降（打印耗时，门槛宽松避免 CI 抖动）。
 */
import { appendPendingImages, applyImageMatches, describeOcrProgress, shouldApplyImageResult } from '../src/data/ocr-session';
import { classifyMatchConfidence, matchSongTitlesForImage, topMatchesForImage } from '../src/data/title-search';
import type { MusicData } from '../src/data/types';
import fixture from './fixtures/music-data.json';

const songs = fixture as unknown as MusicData[];
let failures = 0;
function expect(condition: boolean, label: string, detail = ''): void {
  if (condition) console.log(`PASS ${label}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1) 旧守卫复现：新图 uri 在匹配时尚未加入 imageUris。
{
  const staleImageUris: string[] = [];
  const previous = new Map<string, number[]>();
  const oldApply = (uri: string) => (staleImageUris.includes(uri) ? new Map(previous).set(uri, [1]) : previous);
  expect(oldApply('file://new.jpg').size === 0, '复现旧问题：新图结果被旧守卫丢弃');
}

// 2) 新守卫。
{
  const guard = { removed: new Set<string>(), startedGeneration: 3, currentGeneration: 3 };
  const applied = applyImageMatches(new Map<string, number[]>(), 'file://a.jpg', [1, 2], guard);
  expect(applied.get('file://a.jpg')?.length === 2, '新图结果写入');
  const removed = applyImageMatches(applied, 'file://b.jpg', [3], { ...guard, removed: new Set(['file://b.jpg']) });
  expect(removed === applied && !removed.has('file://b.jpg'), '识别期间删除的图丢弃结果（返回原对象）');
  const stale = applyImageMatches(applied, 'file://c.jpg', [4], { ...guard, currentGeneration: 4 });
  expect(stale === applied, '清空或关闭后的迟到结果丢弃');
  expect(shouldApplyImageResult('file://a.jpg', guard), '未删除的图允许写入');
}

// 3) 缩略图。
{
  expect(appendPendingImages(['a'], ['b', 'a', 'c'], 10).join(',') === 'a,b,c', '缩略图先加入且不重复');
  expect(appendPendingImages(['a', 'b'], ['c', 'd'], 3).join(',') === 'a,b,c', '缩略图不超过上限');
  expect(describeOcrProgress('matching', 2, 3) === '正在匹配曲名：第 2 / 3 张图片…', '状态区分识别中 / 匹配中');
}

// 4) 用户截图文字（曲名换成 fixture 中存在的曲目，其余成绩界面文字原样保留）。
const screenText = (title: string) => `#1 TAP点宙\nHOLD\nSLIDE滑骨効\nTOUCH触模\nBREAK範賛\nCRITICAL|ERFRGT完美| GREAT級好| GooD良好\nPERFLGTBS\n393\n23\n139\n49\n45\n261\n13\n99.9996%\n26\nMASTER大顺\n同步遊玩\n曲目04\nP15650)\n${title}\n0.2667%`;
const target = songs.find(song => song.title === 'True Love Song') ?? songs[0];
{
  matchSongTitlesForImage(songs, 'warmup');
  const started = Date.now();
  const matches = matchSongTitlesForImage(songs, screenText(target.title));
  const elapsed = Date.now() - started;
  const top = topMatchesForImage(matches);
  expect(top[0]?.music.title === target.title, '截图文字第 1 名为曲名', `${top[0]?.music.title}@${top[0]?.score.toFixed(2)}`);
  expect(classifyMatchConfidence(top) === 'high', '截图文字高置信度');
  expect(!top.some(match => /break/i.test(match.music.title)), '「BREAK範賛」等判定标签不再误撞 BREAK 曲目', top.map(match => match.music.title).join(' / '));
  expect(elapsed < 400, '单图匹配耗时', `${elapsed} ms（改前约 1000 ms）`);
}

// 真曲名即使像标签也保留（曲名豁免）。
{
  const breakSong = songs.find(song => /^BREaK! BREaK! BREaK!$/.test(song.title));
  if (breakSong) {
    const top = topMatchesForImage(matchSongTitlesForImage(songs, `${breakSong.title}\nMASTER大顺`));
    expect(top[0]?.music.title === breakSong.title, '真曲名《BREaK! BREaK! BREaK!》仍能识别');
  }
}

if (failures > 0) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('\nocr-session-check: all passed');

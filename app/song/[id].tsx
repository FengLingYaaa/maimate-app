/**
 * 歌曲详情页
 * 展示谱面信息、note分布、推分操作
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  BackHandler,
  View,
  Text,
  ScrollView,
  Pressable,
  StyleSheet,
  Modal,
  TextInput,
} from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useMusicStore, usePlanStore, useScoreStore, useSettingsStore } from '../../src/store';
import { BilibiliSearchPanel, CoverImage, DifficultyBadge, NoteBar, RatingPanel, AchievementLossCard, MusicPlatformBoard, SongShareCard, ShareCardOverlay } from '../../src/components';
import { Colors } from '../../src/constants';
import { DifficultyLabels, getChinaVersionName } from '../../src/constants/game';
import { getOfficialChartConstant, getTotalNotes } from '../../src/data/music-list';
import { formatAchievement, normalizeAchievement } from '../../src/data/rating';
import { formatClearStatus } from '../../src/data/status-labels';
import { shareCardFileName } from '../../src/data/share-card';
import { openMusicPlatformSearch } from '../../src/data/external-links';
import { getMusicPlatformSearchText, MUSIC_PLATFORM_LABELS } from '../../src/data/music-platforms';
import { getSongAliasEntries } from '../../src/data/song-aliases';
import { addCustomAlias, checkCustomAlias, removeCustomAlias } from '../../src/data/custom-aliases';
import { fitAliasFirstLine } from '../../src/data/alias-line';
import type { ChartData, DetailBoardId, MusicPlatform } from '../../src/data/types';

/** 首次测量完成前的临时显示个数（测量通常在一帧内完成）。 */
const ALIAS_PREVIEW_COUNT = 6;
const ALIAS_CHIP_GAP = 6;

export default function SongDetail() {
  const { id, type, difficultyIndex, source } = useLocalSearchParams<{ id: string; type?: 'SD' | 'DX'; difficultyIndex?: string; source?: string }>();
  const router = useRouter();
  const rawData = useMusicStore(s => s.rawData);
  const chartStats = useMusicStore(s => s.chartStats);
  const chartStatsLoading = useMusicStore(s => s.chartStatsLoading);
  const scores = useScoreStore(s => s.scores);
  const settings = useSettingsStore(s => s.settings);
  const isInPlan = usePlanStore(s => s.isInPlan);
  const addEntry = usePlanStore(s => s.addEntry);
  const removeEntry = usePlanStore(s => s.removeEntry);
  const updateTargetScore = usePlanStore(s => s.updateTargetScore);
  const entries = usePlanStore(s => s.entries);

  const music = rawData.find(m => m.id === id && (!type || m.type === type)) || rawData.find(m => m.id === id);
  const sourceValue = Array.isArray(source) ? source[0] : source;
  const requestedDifficulty = Number(Array.isArray(difficultyIndex) ? difficultyIndex[0] : difficultyIndex);

  const [selectedDiff, setSelectedDiff] = useState(0);
  const [planModalVisible, setPlanModalVisible] = useState(false);
  const [coverViewerVisible, setCoverViewerVisible] = useState(false);
  const [customTarget, setCustomTarget] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleBack = useCallback(() => {
    if (sourceValue === 'plan') {
      router.replace('/plan');
    } else if (sourceValue === 'snapshots') {
      // v1.16.7：从快照对比进入，返回时回到快照页而非库页。
      router.replace('/snapshots');
    } else {
      router.back();
    }
  }, [router, sourceValue]);

  useEffect(() => {
    if (!music) return;
    const highestAvailable = Math.min(music.charts.length, music.level.length) - 1;
    const nextDifficulty = Number.isInteger(requestedDifficulty) && requestedDifficulty >= 0
      ? Math.min(requestedDifficulty, Math.max(0, highestAvailable))
      : Math.max(0, highestAvailable);
    setSelectedDiff(nextDifficulty);
  }, [music?.id, music?.type, music?.charts.length, music?.level.length, requestedDifficulty]);

  useEffect(() => {
    if (sourceValue !== 'plan') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => subscription.remove();
  }, [handleBack, sourceValue]);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const showToast = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMessage(message);
    toastTimer.current = setTimeout(() => setToastMessage(null), 1800);
  }, []);

  const handleAddToPlan = useCallback(() => {
    if (!music) return;
    setPlanModalVisible(true);
  }, [music]);

  const handlePlanConfirm = useCallback(() => {
    if (!music) return;
    if (isInPlan(music.id, selectedDiff, music.type)) {
      removeEntry(music.id, selectedDiff, music.type);
      showToast('已从推分计划移除');
    } else {
      addEntry({
        songId: music.id,
        musicType: music.type,
        difficultyIndex: selectedDiff,
      });
      showToast('已添加到推分计划');
    }
    setPlanModalVisible(false);
  }, [music, selectedDiff, isInPlan, addEntry, removeEntry, showToast]);

  const targetEntry = music
    ? entries.find(entry => entry.songId === music.id && entry.difficultyIndex === selectedDiff && entry.musicType === music.type)
    : undefined;

  useEffect(() => {
    setCustomTarget(targetEntry?.targetScore === undefined ? '' : String(targetEntry.targetScore));
  }, [targetEntry?.targetScore, music?.id, selectedDiff]);

  // v1.18.0：别名小节（Yuzu 别名库）。SD/DX 同名两条记录的别名合并去重展示。
  // v1.19.0：合并本地自定义别名（自定义在前、带「自定义」标注），可添加/长按删除。
  const [aliasesExpanded, setAliasesExpanded] = useState(false);
  const [aliasRevision, setAliasRevision] = useState(0);
  const [aliasEditing, setAliasEditing] = useState(false);
  const [aliasInput, setAliasInput] = useState('');
  const [aliasMessage, setAliasMessage] = useState<string | null>(null);
  const sameTitleSongs = useMemo(
    () => (music ? rawData.filter(candidate => candidate.title === music.title && candidate.id !== music.id) : []),
    [music, rawData],
  );
  const aliases = useMemo(() => {
    if (!music) return [];
    const merged = [music, ...sameTitleSongs].flatMap(song => getSongAliasEntries(song));
    merged.sort((left, right) => (left.source === right.source ? 0 : left.source === 'custom' ? -1 : 1));
    const seen = new Set<string>();
    return merged.filter(alias => {
      const key = alias.text.trim().normalize('NFKC').toLocaleLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // aliasRevision：自定义别名增删后重新读取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [music, sameTitleSongs, aliasRevision]);
  const customAliasCount = aliases.filter(alias => alias.source === 'custom').length;

  // v1.20.0：别名默认只显示一行——隐藏层测量每个 chip 的宽度，算出第一行能放几个。
  const [aliasRowWidth, setAliasRowWidth] = useState(0);
  const [aliasChipWidths, setAliasChipWidths] = useState<Record<string, number>>({});
  const [aliasMoreWidth, setAliasMoreWidth] = useState(0);
  const aliasKeys = useMemo(() => aliases.map(alias => `${alias.source}:${alias.text}`), [aliases]);
  const aliasMoreLabel = `展开 · 共 ${aliases.length} 个`;
  const aliasFirstLineCount = useMemo(() => {
    const widths = aliasKeys.map(key => aliasChipWidths[key]);
    if (aliasRowWidth <= 0 || aliasMoreWidth <= 0 || widths.some(width => width === undefined)) return Math.min(ALIAS_PREVIEW_COUNT, aliases.length);
    return fitAliasFirstLine(widths as number[], aliasRowWidth, ALIAS_CHIP_GAP, aliasMoreWidth);
  }, [aliasKeys, aliasChipWidths, aliasRowWidth, aliasMoreWidth, aliases.length]);
  const aliasNeedsToggle = aliasFirstLineCount < aliases.length;
  const visibleAliases = aliasesExpanded || !aliasNeedsToggle ? aliases : aliases.slice(0, aliasFirstLineCount);

  /** 自定义别名按 songId 保存；同名的 SD/DX 两条记录一起写，保证两种谱面都能搜到。 */
  const saveCustomAlias = useCallback(async (text: string) => {
    if (!music) return;
    for (const song of [music, ...sameTitleSongs]) await addCustomAlias(song.id, text);
    setAliasInput('');
    setAliasEditing(false);
    setAliasMessage(`已添加自定义别名「${text}」（仅保存在本机）`);
    setAliasRevision(value => value + 1);
  }, [music, sameTitleSongs]);

  const submitCustomAlias = useCallback(() => {
    if (!music) return;
    const check = checkCustomAlias(aliasInput, music, rawData);
    if (!check.ok) {
      setAliasMessage(check.message ?? '无法添加这个别名');
      return;
    }
    if (check.sharedWith.length > 0) {
      const names = check.sharedWith.slice(0, 3).map(song => `「${song.title}」`).join('、');
      Alert.alert(
        '别名已被其它歌使用',
        `${names}${check.sharedWith.length > 3 ? ` 等 ${check.sharedWith.length} 首` : ''}也叫「${check.alias}」。搜索时会并列显示，由你自己区分。仍要添加吗？`,
        [
          { text: '取消', style: 'cancel' },
          { text: '仍然添加', onPress: () => { void saveCustomAlias(check.alias); } },
        ],
      );
      return;
    }
    void saveCustomAlias(check.alias);
  }, [aliasInput, music, rawData, saveCustomAlias]);

  const confirmRemoveCustomAlias = useCallback((text: string) => {
    if (!music) return;
    Alert.alert('删除自定义别名', `删除「${text}」？删除后该曲的搜索结果恢复为 Yuzu 别名库的原始结果。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          for (const song of [music, ...sameTitleSongs]) await removeCustomAlias(song.id, text);
          setAliasMessage(`已删除自定义别名「${text}」`);
          setAliasRevision(value => value + 1);
        },
      },
    ]);
  }, [music, sameTitleSongs]);
  const searchAlias = useCallback((alias: string) => {
    router.push({ pathname: '/' as any, params: { q: alias } });
  }, [router]);

  if (!music) {
    return (
      <View style={styles.notFound}>
        <Text style={styles.notFoundText}>歌曲未找到</Text>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backLink}>返回</Text>
        </Pressable>
      </View>
    );
  }

  const chart: ChartData | undefined = music.charts[selectedDiff];
  const ds = getOfficialChartConstant(music, selectedDiff) ?? undefined;
  const level = music.level[selectedDiff];
  const isDX = music.type === 'DX';
  const stats = chartStats[music.id]?.[selectedDiff] || undefined;
  const currentScore = scores.find(score =>
    score.songId === music.id && score.type === music.type && score.difficultyIndex === selectedDiff,
  );
  const inPlan = isInPlan(music.id, selectedDiff, music.type);
  // v1.14.0：分享卡片预览层开关（按需渲染，无自动触发路径）。
  const [shareCardVisible, setShareCardVisible] = useState(false);
  const commitCustomTarget = () => {
    const normalized = customTarget.trim().replace(',', '.');
    if (!normalized) {
      updateTargetScore(music.id, selectedDiff, null, music.type);
      return;
    }
    const value = normalizeAchievement(Number(normalized));
    if (value === null) {
      showToast('目标需要是 0–100.5 之间的数字');
      return;
    }
    updateTargetScore(music.id, selectedDiff, Math.min(100.5, value), music.type);
    showToast(`已设置目标 ${Math.min(100.5, value)}`);
  };

  const openMusicPlatform = async (platform: MusicPlatform) => {
    try {
      const result = await openMusicPlatformSearch(platform, music.title, music.basic_info.artist, { appSearchFirst: settings.musicAppSearchFirst });
      const channel = result === 'app' ? `${MUSIC_PLATFORM_LABELS[platform]}应用` : `${MUSIC_PLATFORM_LABELS[platform]}网页`;
      showToast(`已打开${channel}，搜索词已复制`);
    } catch {
      showToast('无法打开音乐平台');
    }
  };

  const boardOrder = useMemo(
    () => (Object.keys(settings.detailBoards) as DetailBoardId[]).sort((a, b) => settings.detailBoards[a].order - settings.detailBoards[b].order),
    [settings.detailBoards],
  );

  return (
    <>
      <Stack.Screen
        options={{
          title: music.title,
          headerStyle: { backgroundColor: Colors.bg.primary },
          headerTintColor: Colors.text.primary,
          headerTitleStyle: { fontWeight: '700' },
           headerLeft: sourceValue === 'plan'
             ? () => <Pressable onPress={handleBack} hitSlop={12}><Text style={styles.headerBack}>‹ 计划</Text></Pressable>
             : undefined,
        }}
      />
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        {/* 歌曲基本信息 */}
        <View style={styles.heroCard}>
          <Pressable onPress={() => setCoverViewerVisible(true)} accessibilityLabel={`查看 ${music.title} 曲绘大图`}>
            <CoverImage music={music} allSongs={rawData} style={styles.heroCover} preferFull accessibilityLabel={`${music.title} 曲绘`} />
          </Pressable>
          <View style={styles.heroInfo}>
            <Text style={styles.heroTitle}>{music.title}</Text>
            <Text style={styles.heroArtist}>{music.basic_info.artist}</Text>
            <View style={styles.heroMeta}>
              <Text style={styles.heroMetaText}>{music.basic_info.genre}</Text>
              <Text style={styles.dot}>·</Text>
              <Text style={styles.heroMetaText}>BPM {music.basic_info.bpm}</Text>
              <Text style={styles.dot}>·</Text>
              <Text style={[styles.heroMetaText, styles.typeTag, isDX && styles.typeDx]}>
                {music.type}
              </Text>
            </View>
            <Text style={styles.heroVersion}>原始版本：{music.basic_info.from}</Text>
            <Text style={styles.heroVersion}>国区版本：{getChinaVersionName(music.basic_info.from)}</Text>
          </View>
        </View>

        {/* v1.18.0：别名（点 chip 回曲库搜索该别名）；v1.19.0：始终显示，可添加/长按删除自定义别名 */}
        <View style={styles.section}>
          <View style={styles.aliasHeader}>
            <Text style={[styles.sectionTitle, styles.aliasHeaderTitle]}>别名 · {aliases.length}</Text>
            <Pressable onPress={() => { setAliasEditing(value => !value); setAliasMessage(null); }} hitSlop={8} accessibilityLabel="添加自定义别名">
              <Text style={styles.aliasAddText}>{aliasEditing ? '取消' : '＋ 添加我的叫法'}</Text>
            </Pressable>
          </View>
          {aliasEditing && (
            <View style={styles.aliasInputRow}>
              <TextInput
                style={styles.aliasInput}
                value={aliasInput}
                onChangeText={setAliasInput}
                placeholder="输入你习惯的叫法（最长 40 字）"
                placeholderTextColor={Colors.text.muted}
                maxLength={60}
                autoFocus
                onSubmitEditing={submitCustomAlias}
                returnKeyType="done"
              />
              <Pressable style={styles.aliasSaveButton} onPress={submitCustomAlias}>
                <Text style={styles.aliasSaveText}>保存</Text>
              </Pressable>
            </View>
          )}
          {!!aliasMessage && <Text style={styles.aliasMessage}>{aliasMessage}</Text>}
          {aliases.length > 0 ? (
            <View style={styles.aliasChipRow} onLayout={event => setAliasRowWidth(event.nativeEvent.layout.width)}>
              {/* 隐藏的测量层：与可见 chip 同样式，只用于取宽度 */}
              <View style={styles.aliasMeasureLayer} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {aliases.map((alias, index) => (
                  <View
                    key={aliasKeys[index]}
                    style={[styles.aliasChip, alias.source === 'custom' && styles.aliasChipCustom]}
                    onLayout={event => {
                      const width = event.nativeEvent.layout.width;
                      const key = aliasKeys[index];
                      setAliasChipWidths(previous => (previous[key] === width ? previous : { ...previous, [key]: width }));
                    }}
                  >
                    <Text style={styles.aliasChipText} numberOfLines={1}>
                      {alias.source === 'custom' && <Text style={styles.aliasCustomTag}>自定义 </Text>}
                      {alias.text}
                    </Text>
                  </View>
                ))}
                <View style={styles.aliasMoreChip} onLayout={event => setAliasMoreWidth(event.nativeEvent.layout.width)}>
                  <Text style={styles.aliasMoreText}>{aliasMoreLabel}</Text>
                </View>
              </View>
              {visibleAliases.map(alias => (
                <Pressable
                  key={`${alias.source}:${alias.text}`}
                  style={({ pressed }) => [styles.aliasChip, alias.source === 'custom' && styles.aliasChipCustom, pressed && styles.aliasChipPressed]}
                  onPress={() => searchAlias(alias.text)}
                  onLongPress={alias.source === 'custom' ? () => confirmRemoveCustomAlias(alias.text) : undefined}
                  accessibilityRole="button"
                  accessibilityLabel={`${alias.source === 'custom' ? '自定义别名' : '别名'} ${alias.text}`}
                >
                  <Text style={styles.aliasChipText} numberOfLines={1}>
                    {alias.source === 'custom' && <Text style={styles.aliasCustomTag}>自定义 </Text>}
                    {alias.text}
                  </Text>
                </Pressable>
              ))}
              {aliasNeedsToggle && (
                <Pressable style={styles.aliasMoreChip} onPress={() => setAliasesExpanded(value => !value)} accessibilityRole="button">
                  <Text style={styles.aliasMoreText}>{aliasesExpanded ? '收起' : aliasMoreLabel}</Text>
                </Pressable>
              )}
            </View>
          ) : (
            <Text style={styles.aliasSource}>这首歌还没有别名，可以添加你自己的叫法。</Text>
          )}
          <Text style={styles.aliasSource}>
            别名来自 Yuzu 别名库（社区投票），点击可在曲库中搜索{customAliasCount > 0 ? '；「自定义」只保存在本机，长按可删除' : ''}
          </Text>
        </View>

        {/* 难度选择器 */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>难度选择</Text>
          <View style={styles.diffRow}>
            {music.level.map((lv, i) => (
              <Pressable
                key={i}
                style={[styles.diffChip, selectedDiff === i && styles.diffChipActive]}
                onPress={() => setSelectedDiff(i)}
              >
                <DifficultyBadge
                  index={i}
                  level={lv}
                  ds={getOfficialChartConstant(music, i) ?? undefined}
                  size="lg"
                  highlighted={selectedDiff === i}
                />
              </Pressable>
            ))}
          </View>
        </View>

        {inPlan && (
          <View style={styles.targetEditorCard}>
            <Text style={styles.targetEditorTitle}>推分目标</Text>
            <Text style={styles.targetEditorHint}>已设置目标后，计划列表只显示目标和目标 Rating；其他目标可在这里自定义。</Text>
            <View style={styles.targetPresetRow}>
              {[100, 100.5].map(target => (
                <Pressable key={target} style={[styles.detailTargetPreset, targetEntry?.targetScore === target && styles.detailTargetPresetActive]} onPress={() => { updateTargetScore(music.id, selectedDiff, targetEntry?.targetScore === target ? null : target, music.type); setCustomTarget(targetEntry?.targetScore === target ? '' : String(target)); }}>
                  <Text style={[styles.detailTargetText, targetEntry?.targetScore === target && styles.detailTargetTextActive]}>{target}</Text>
                </Pressable>
              ))}
              <TextInput style={styles.customTargetInput} value={customTarget} onChangeText={setCustomTarget} onEndEditing={commitCustomTarget} keyboardType="decimal-pad" placeholder="自定义，如 99.8" placeholderTextColor={Colors.text.muted} />
              <Pressable style={styles.customTargetButton} onPress={commitCustomTarget}><Text style={styles.customTargetButtonText}>保存</Text></Pressable>
            </View>
            {!!targetEntry?.targetScore && <Text style={styles.targetSavedText}>当前目标：{targetEntry.targetScore}</Text>}
          </View>
        )}

        {/* 谱面详情 */}
        {chart && (
          <>
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>谱面详情</Text>
              <View style={styles.chartCard}>
                {/* 定数与等级 */}
                <View style={styles.chartHeader}>
                  <View style={styles.chartHeaderInfo}>
                    <Text style={styles.chartLevel}>
                      {DifficultyLabels[selectedDiff]} {level}
                    </Text>
                    <Text style={styles.chartDs}>
                      {ds === undefined ? '官方定数: 无详细定数（宴会场或数据缺失）' : `官方定数: ${ds.toFixed(1)}`}
                    </Text>
                    <Text style={styles.chartDs}>
                      {stats ? `拟合定数: ${stats.fit_diff.toFixed(2)} · 样本 ${stats.cnt}` : chartStatsLoading ? '拟合定数加载中…' : '暂无拟合定数'}
                    </Text>
                  </View>
                  <View style={styles.totalNotes}>
                    <Text style={styles.totalNotesNum}>{getTotalNotes(chart)}</Text>
                    <Text style={styles.totalNotesLabel}>Total Notes</Text>
                  </View>
                </View>

                {/* Note 分布条 */}
                <View style={styles.noteSection}>
                  <Text style={styles.noteSectionTitle}>Note 分布</Text>
                  <NoteBar chart={chart} isDX={isDX} />
                </View>

                {/* Note 详细数据 */}
                <View style={styles.noteDetail}>
                  {(() => {
                    const labels = isDX
                      ? ['TAP', 'HOLD', 'SLIDE', 'TOUCH', 'BREAK']
                      : ['TAP', 'HOLD', 'SLIDE', 'BREAK'];
                    return chart.notes.map((count, i) => (
                      <View key={i} style={styles.noteItem}>
                        <Text style={styles.noteCount}>{count}</Text>
                        <Text style={styles.noteLabel}>{labels[i]}</Text>
                      </View>
                    ));
                  })()}
                </View>

                {/* 谱师 */}
                <View style={styles.charterRow}>
                  <Text style={styles.charterLabel}>谱师</Text>
                  <Text style={styles.charterValue}>{chart.charter || '-'}</Text>
                </View>

                {/* v1.16.7：数字 ID（查曲/反馈场景需要精确 ID）。 */}
                <View style={styles.charterRow}>
                  <Text style={styles.charterLabel}>ID</Text>
                  <Text style={styles.charterValue}>{music.id}</Text>
                </View>

                {currentScore ? (
                  <View style={styles.importedScoreCard}>
                    <Text style={styles.importedScoreTitle}>已导入成绩</Text>
                    <Text style={styles.importedScoreValue}>{formatAchievement(currentScore.achievement)} · DX Score {currentScore.dxScore}</Text>
                    <Text style={styles.importedScoreMeta}>
                      {currentScore.fc ? `${formatClearStatus(currentScore.fc)} ` : ''}{currentScore.fs ? `${formatClearStatus(currentScore.fs)} ` : ''}
                      {currentScore.serverRating === undefined ? '' : `· 服务器 RA ${currentScore.serverRating}`}
                    </Text>
                  </View>
                ) : (
                  <Text style={styles.importedScoreEmpty}>尚未导入该难度成绩</Text>
                )}

                <Pressable style={styles.shareCardButton} onPress={() => setShareCardVisible(true)}>
                  <Text style={styles.shareCardButtonText}>分享成绩卡片</Text>
                </Pressable>

                {boardOrder.map(boardId => {
                  switch (boardId) {
                    case 'rating':
                      return <RatingPanel key="rating" ds={ds} fitDiff={stats?.fit_diff} loading={chartStatsLoading} defaultCollapsed={settings.detailBoards.rating.collapsed} />;
                    case 'achievement':
                      return chart ? <AchievementLossCard key="achievement" notes={chart.notes} defaultCollapsed={settings.detailBoards.achievement.collapsed} /> : null;
                    case 'bilibili':
                      return <BilibiliSearchPanel
                        key="bilibili"
                        songId={music.id}
                        songTitle={music.title}
                        musicType={music.type}
                        difficultyIndex={selectedDiff}
                        defaultCollapsed={settings.detailBoards.bilibili.collapsed}
                      />;
                    case 'platform':
                      return <MusicPlatformBoard
                        key="platform"
                        defaultPlatform={settings.defaultMusicPlatform}
                        defaultCollapsed={settings.detailBoards.platform.collapsed}
                        searchText={getMusicPlatformSearchText(music.title, music.basic_info.artist)}
                        onOpen={platform => void openMusicPlatform(platform)}
                      />;
                    default:
                      return null;
                  }
                })}
              </View>
            </View>

          </>
        )}

        {/* 操作按钮 */}
        <View style={styles.actions}>
          <Pressable
            style={[styles.actionBtn, inPlan ? styles.actionBtnRemove : styles.actionBtnAdd]}
            onPress={handleAddToPlan}
          >
            <Text style={[styles.actionBtnText, inPlan && styles.actionBtnTextRemove]}>
              {inPlan ? '✓ 已在推分计划' : '📋 添加到推分计划'}
            </Text>
          </Pressable>
        </View>

        {/* 数据来源标注 */}
        <Text style={styles.attribution}>
          数据来源: Diving-Fish 舞萌DX查分器 (MIT)
        </Text>
      </ScrollView>

      {/* v1.15.2：分享预览层移到 ScrollView 外——绝对定位全屏遮罩在滚动内容里会随内容定位（v1.15.1 错位根因）。 */}
      {shareCardVisible && (
        <ShareCardOverlay
          visible
          fileName={shareCardFileName('MaiMate-song')}
          onClose={() => setShareCardVisible(false)}
          card={(
            <SongShareCard
              music={music}
              difficultyIndex={selectedDiff}
              score={currentScore}
              officialConstant={ds}
            />
          )}
        />
      )}

      {/* v1.15.0：曲绘大图查看器（点背景关闭，自绘 overlay）。 */}
      <Modal transparent visible={coverViewerVisible} animationType="fade" onRequestClose={() => setCoverViewerVisible(false)}>
        <Pressable style={styles.coverViewerBackdrop} onPress={() => setCoverViewerVisible(false)}>
          <CoverImage music={music} allSongs={rawData} style={styles.coverViewerImage} preferFull />
          <Text style={styles.coverViewerHint}>已加载源图为 512×512 · 点任意处关闭</Text>
        </Pressable>
      </Modal>

      <Modal
        transparent
        visible={planModalVisible}
        animationType="fade"
        onRequestClose={() => setPlanModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.planModalCard}>
            <Text style={styles.planModalTitle}>{inPlan ? '已在推分计划中' : '添加到推分计划'}</Text>
            <Text style={styles.planModalMessage}>
              {inPlan
                ? `要从计划中移除「${music.title}」的${DifficultyLabels[selectedDiff]}谱面吗？`
                : `将「${music.title}」的${DifficultyLabels[selectedDiff]}谱面加入推分计划？`}
            </Text>
            <View style={styles.planModalActions}>
              <Pressable style={styles.planCancelButton} onPress={() => setPlanModalVisible(false)}>
                <Text style={styles.planCancelText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.planConfirmButton, inPlan && styles.planRemoveButton]}
                onPress={handlePlanConfirm}
              >
                <Text style={styles.planConfirmText}>{inPlan ? '移除' : '添加'}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {toastMessage && (
        <View pointerEvents="none" style={styles.toast}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.bg.primary,
  },
  content: {
    paddingBottom: 40,
  },
  notFound: {
    flex: 1,
    backgroundColor: Colors.bg.primary,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  notFoundText: {
    fontSize: 16,
    color: Colors.text.muted,
  },
  backLink: {
    fontSize: 14,
    color: Colors.accent.primary,
    fontWeight: '600',
  },
  // Hero card
  heroCard: {
    flexDirection: 'row',
    margin: 12,
    padding: 14,
    backgroundColor: Colors.bg.secondary,
    borderRadius: 16,
    gap: 14,
    borderWidth: 1,
    borderColor: Colors.border.light,
  },
  heroCover: {
    width: 100,
    height: 100,
    borderRadius: 12,
    backgroundColor: Colors.bg.tertiary,
  },
  coverViewerBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  coverViewerImage: {
    width: '92%' as any,
    aspectRatio: 1,
    borderRadius: 8,
  },
  coverViewerHint: { fontSize: 11, color: Colors.text.muted },
  heroInfo: {
    flex: 1,
    justifyContent: 'center',
    gap: 3,
  },
  heroTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: Colors.text.primary,
  },
  heroArtist: {
    fontSize: 14,
    color: Colors.text.secondary,
  },
  heroMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
  },
  heroMetaText: {
    fontSize: 12,
    color: Colors.text.muted,
  },
  dot: {
    fontSize: 12,
    color: Colors.text.muted,
  },
  typeTag: {
    fontWeight: '600',
  },
  typeDx: {
    color: Colors.accent.secondary,
  },
  heroVersion: {
    fontSize: 11,
    color: Colors.text.muted,
  },
  // Sections
  section: {
    marginTop: 8,
    paddingHorizontal: 16,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text.secondary,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  // v1.18.0：别名 chips
  aliasChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: ALIAS_CHIP_GAP,
  },
  aliasMeasureLayer: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: ALIAS_CHIP_GAP,
    opacity: 0,
  },
  aliasChip: {
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: Colors.bg.secondary,
    borderWidth: 1,
    borderColor: Colors.border.light,
  },
  aliasHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  aliasHeaderTitle: { marginBottom: 0 },
  aliasAddText: { fontSize: 12, fontWeight: '800', color: Colors.accent.primary },
  aliasInputRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  aliasInput: { flex: 1, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: Colors.border.light, backgroundColor: Colors.bg.secondary, color: Colors.text.primary, fontSize: 13 },
  aliasSaveButton: { justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, backgroundColor: Colors.accent.primary },
  aliasSaveText: { fontSize: 13, fontWeight: '800', color: '#fff' },
  aliasMessage: { fontSize: 11, color: Colors.accent.secondary, marginBottom: 6 },
  aliasChipCustom: { borderColor: Colors.accent.primary, backgroundColor: `${Colors.accent.primary}14` },
  aliasCustomTag: { fontSize: 10, fontWeight: '800', color: Colors.accent.primary },
  aliasChipPressed: {
    borderColor: Colors.accent.secondary,
    backgroundColor: Colors.bg.tertiary,
  },
  aliasChipText: {
    fontSize: 12,
    color: Colors.text.primary,
  },
  aliasMoreChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.accent.secondary,
  },
  aliasMoreText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.accent.secondary,
  },
  aliasSource: {
    marginTop: 6,
    fontSize: 10,
    color: Colors.text.muted,
  },
  // Difficulty selector
  diffRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  diffChip: {
    padding: 4,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  diffChipActive: {
    borderColor: Colors.accent.primary,
  },
  // Chart card
  chartCard: {
    backgroundColor: Colors.bg.secondary,
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: Colors.border.light,
    gap: 14,
  },
  chartHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  // 左侧信息区约束宽度，避免长文案（如宴会场的“无详细定数”提示）把
  // 右侧 Total Notes 挤出卡片边界。
  chartHeaderInfo: {
    flex: 1,
    minWidth: 0,
  },
  chartLevel: {
    fontSize: 20,
    fontWeight: '800',
    color: Colors.text.primary,
  },
  chartDs: {
    fontSize: 13,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  importedScoreCard: {
    padding: 10,
    borderRadius: 10,
    backgroundColor: `${Colors.functional.success}16`,
    borderWidth: 1,
    borderColor: `${Colors.functional.success}55`,
    gap: 3,
  },
  importedScoreTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.functional.success,
  },
  importedScoreValue: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.text.primary,
  },
  importedScoreMeta: {
    fontSize: 11,
    color: Colors.text.secondary,
  },
  importedScoreEmpty: {
    fontSize: 11,
    color: Colors.text.muted,
  },
  shareCardButton: {
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: `${Colors.accent.primary}1a`,
    borderWidth: 1,
    borderColor: Colors.accent.primary,
  },
  shareCardButtonText: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.accent.primary,
  },
  totalNotes: {
    alignItems: 'center',
  },
  totalNotesNum: {
    fontSize: 28,
    fontWeight: '800',
    color: Colors.accent.primary,
  },
  totalNotesLabel: {
    fontSize: 10,
    color: Colors.text.muted,
    textTransform: 'uppercase',
  },
  noteSection: {
    gap: 6,
  },
  noteSectionTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.text.secondary,
  },
  noteDetail: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: Colors.bg.tertiary,
    borderRadius: 10,
    padding: 12,
  },
  noteItem: {
    alignItems: 'center',
    gap: 2,
  },
  noteCount: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.text.primary,
  },
  noteLabel: {
    fontSize: 10,
    color: Colors.text.muted,
    fontWeight: '600',
  },
  charterRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  charterLabel: {
    fontSize: 12,
    color: Colors.text.muted,
    fontWeight: '600',
  },
  charterValue: {
    fontSize: 14,
    color: Colors.text.primary,
  },
  headerBack: { fontSize: 15, fontWeight: '800', color: Colors.accent.primary },
  platformCard: { marginTop: 10, padding: 12, borderRadius: 12, backgroundColor: Colors.bg.tertiary, gap: 8 },
  platformHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  platformTitle: { fontSize: 12, fontWeight: '800', color: Colors.text.primary },
  platformDefault: { fontSize: 10, color: Colors.text.muted },
  platformRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  platformButton: { paddingHorizontal: 9, paddingVertical: 7, borderRadius: 8, backgroundColor: Colors.bg.secondary, borderWidth: 1, borderColor: Colors.border.light },
  platformButtonActive: { borderColor: Colors.accent.primary, backgroundColor: `${Colors.accent.primary}22` },
  platformButtonText: { fontSize: 10, color: Colors.text.secondary },
  platformButtonTextActive: { color: Colors.accent.primary, fontWeight: '800' },
  platformNote: { fontSize: 10, lineHeight: 15, color: Colors.text.muted },
  targetEditorCard: { marginTop: 14, marginHorizontal: 16, padding: 12, borderRadius: 12, backgroundColor: Colors.bg.secondary, gap: 7 },
  targetEditorTitle: { fontSize: 13, fontWeight: '800', color: Colors.text.primary },
  targetEditorHint: { fontSize: 10, lineHeight: 15, color: Colors.text.muted },
  targetPresetRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  detailTargetPreset: { minWidth: 52, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, backgroundColor: Colors.bg.tertiary, borderWidth: 1, borderColor: Colors.border.light, alignItems: 'center' },
  detailTargetPresetActive: { borderColor: Colors.accent.primary, backgroundColor: `${Colors.accent.primary}22` },
  detailTargetText: { fontSize: 11, color: Colors.text.secondary, fontWeight: '700' },
  detailTargetTextActive: { color: Colors.accent.primary },
  customTargetInput: { flex: 1, minWidth: 100, height: 36, paddingHorizontal: 8, borderRadius: 7, backgroundColor: Colors.bg.tertiary, borderWidth: 1, borderColor: Colors.border.light, color: Colors.text.primary, fontSize: 11 },
  customTargetButton: { paddingHorizontal: 10, paddingVertical: 9, borderRadius: 7, backgroundColor: Colors.accent.secondary },
  customTargetButtonText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  targetSavedText: { fontSize: 10, color: Colors.accent.primary },
  // Actions
  actions: {
    marginTop: 20,
    paddingHorizontal: 16,
  },
  actionBtn: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  actionBtnAdd: {
    backgroundColor: Colors.accent.primary,
  },
  actionBtnRemove: {
    backgroundColor: `${Colors.functional.danger}22`,
    borderWidth: 1,
    borderColor: Colors.functional.danger,
  },
  actionBtnText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#fff',
  },
  actionBtnTextRemove: {
    color: Colors.functional.danger,
  },
  modalBackdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
  },
  planModalCard: {
    width: '100%',
    maxWidth: 420,
    padding: 20,
    borderRadius: 18,
    backgroundColor: Colors.bg.secondary,
    borderWidth: 1,
    borderColor: Colors.border.accent,
  },
  planModalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: Colors.text.primary,
  },
  planModalMessage: {
    marginTop: 10,
    fontSize: 13,
    lineHeight: 20,
    color: Colors.text.secondary,
  },
  planModalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 20,
  },
  planCancelButton: {
    minWidth: 82,
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: Colors.bg.tertiary,
  },
  planCancelText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.text.secondary,
  },
  planConfirmButton: {
    minWidth: 82,
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: Colors.accent.primary,
  },
  planRemoveButton: {
    backgroundColor: Colors.functional.danger,
  },
  planConfirmText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#fff',
  },
  toast: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 34,
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: 'rgba(25, 25, 34, 0.94)',
  },
  toastText: {
    fontSize: 13,
    color: '#fff',
    fontWeight: '700',
  },
  // Attribution
  attribution: {
    textAlign: 'center',
    fontSize: 11,
    color: Colors.text.muted,
    marginTop: 24,
    paddingHorizontal: 16,
  },
});
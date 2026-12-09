/**
 * Rating 历史（v1.18.0）：折线图 + 统计 + 最近记录。每次成绩同步成功记一个点。
 * v1.20.0：可从本机快照补录以往数据；点曲线或某条记录打开当时的 B50（历史 B50 页）。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { Colors } from '../src/constants';
import { RatingHistoryChart } from '../src/components/RatingHistoryChart';
import { useRatingHistoryStore } from '../src/store/rating-history-store';
import {
  buildRatingHistoryShareData,
  computeRatingHistoryStats,
  formatRatingHistoryShareText,
  sliceRatingHistory,
  type RatingHistoryRange,
} from '../src/data/rating-history';
import { ShareCardOverlay } from '../src/components/ShareCardOverlay';
import { renderRatingHistoryShareCard, shareCardFileName } from '../src/data/share-card';
import { useScoreStore } from '../src/store';
import { useB50HistoryStore } from '../src/store/b50-history-store';
import { runSnapshotBackfill } from '../src/store/snapshot-backfill-runner';
import type { RatingHistoryPoint } from '../src/data/rating-history';

const RANGE_OPTIONS: ReadonlyArray<readonly [RatingHistoryRange, string]> = [['30d', '近 30 天'], ['90d', '近 90 天'], ['all', '全部']];

function formatDelta(value: number | null): string {
  if (value === null) return '—';
  if (value > 0) return `+${value}`;
  return String(value);
}

function deltaColor(value: number | null): string {
  if (value === null || value === 0) return Colors.text.primary;
  return value > 0 ? Colors.functional.success : Colors.functional.danger;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function RatingHistoryPage() {
  const points = useRatingHistoryStore(state => state.points);
  const loaded = useRatingHistoryStore(state => state.loaded);
  const load = useRatingHistoryStore(state => state.load);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const stats = useMemo(() => computeRatingHistoryStats(points), [points]);

  // v1.20.0：历史 B50 与快照补录。
  const b50Items = useB50HistoryStore(state => state.items);
  const b50Loaded = useB50HistoryStore(state => state.loaded);
  const loadB50 = useB50HistoryStore(state => state.load);
  const snapshotCount = useScoreStore(state => state.snapshots.length);
  const [backfilling, setBackfilling] = useState(false);
  const [backfillMessage, setBackfillMessage] = useState<string | null>(null);
  useEffect(() => {
    if (!b50Loaded) void loadB50();
  }, [b50Loaded, loadB50]);

  /** 打开某个时刻的 B50：取不晚于该时刻的最近一份（相同 B50 不重复存，所以取「当时有效」的那份）。 */
  const openB50At = (point: RatingHistoryPoint) => {
    if (b50Items.length === 0) {
      setBackfillMessage('还没有历史 B50。可以先点「从快照补录」，或同步一次成绩。');
      return;
    }
    const at = Date.parse(point.at);
    const match = b50Items.find(item => Date.parse(item.at) <= at) ?? b50Items[b50Items.length - 1];
    router.push({ pathname: '/b50-history' as any, params: { id: match.id } });
  };

  const handleBackfill = async () => {
    setBackfilling(true);
    setBackfillMessage(null);
    try {
      const result = await runSnapshotBackfill();
      setBackfillMessage(result.snapshots === 0
        ? '本机还没有快照，无法补录。'
        : `已读取 ${result.snapshots} 份快照：补录 Rating 记录 ${result.ratingPoints} 个、历史 B50 ${result.b50Records} 份${result.ratingPoints + result.b50Records === 0 ? '（都已记录过）' : ''}。`);
    } catch (error: any) {
      setBackfillMessage(`补录失败：${error?.message || '未知错误'}`);
    } finally {
      setBackfilling(false);
    }
  };
  const recent = useMemo(() => points.slice(-10).reverse(), [points]);

  // v1.19.0：分享图。数据为空不显示分享入口；点太少只显示当前 Rating；图片失败给文字版。
  const profile = useScoreStore(state => state.profile);
  const [shareVisible, setShareVisible] = useState(false);
  const [shareRange, setShareRange] = useState<RatingHistoryRange>('30d');
  const rangeLabel = RANGE_OPTIONS.find(([value]) => value === shareRange)?.[1] ?? '全部';
  const shareData = useMemo(() => {
    const sliced = sliceRatingHistory(points, shareRange);
    // 区间内没有点时退回最近一个点（只显示当前 Rating）。
    return buildRatingHistoryShareData(sliced.length > 0 ? sliced : points.slice(-1));
  }, [points, shareRange]);

  return (
    <View style={styles.root}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: 'Rating 历史',
          headerStyle: { backgroundColor: Colors.bg.primary },
          headerTintColor: Colors.text.primary,
          headerRight: () => (points.length > 0 ? (
            <Pressable onPress={() => setShareVisible(true)} hitSlop={8} accessibilityLabel="分享 Rating 历史">
              <Text style={styles.shareText}>分享</Text>
            </Pressable>
          ) : null),
        }}
      />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.headline}>
          <Text style={styles.headlineLabel}>当前 Rating</Text>
          <Text style={styles.headlineValue}>{stats.latest ?? '—'}</Text>
          <Text style={styles.headlineSub}>共记录 {stats.count} 次同步</Text>
        </View>

        <View style={styles.card}>
          <RatingHistoryChart points={points} onSelectPoint={openB50At} />
          {points.length > 0 && <Text style={styles.hint}>点曲线查看当时的 B50</Text>}
          {points.length === 1 && (
            <Text style={styles.hint}>已开始记录。下次同步成绩后会连成曲线。</Text>
          )}
        </View>

        <View style={styles.statsRow}>
          <StatCell label="最高 Rating" value={stats.max === null ? '—' : String(stats.max)} />
          <StatCell label="最低 Rating" value={stats.min === null ? '—' : String(stats.min)} />
          <StatCell label="7 日变化" value={formatDelta(stats.change7d)} color={deltaColor(stats.change7d)} />
          <StatCell label="30 日变化" value={formatDelta(stats.change30d)} color={deltaColor(stats.change30d)} />
        </View>

        {recent.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>最近记录</Text>
            <View style={[styles.tableRow, styles.tableHead]}>
              <Text style={[styles.cellTime, styles.headText]}>时间</Text>
              <Text style={[styles.cellNum, styles.headText]}>Rating</Text>
              <Text style={[styles.cellNum, styles.headText]}>B50</Text>
              <Text style={[styles.cellNum, styles.headText]}>曲目</Text>
            </View>
            {recent.map((point, index) => {
              const previous = recent[index + 1];
              const delta = previous ? point.totalRating - previous.totalRating : null;
              return (
                <Pressable key={point.at} style={styles.tableRow} onPress={() => openB50At(point)}>
                  <Text style={styles.cellTime}>{formatTime(point.at)}</Text>
                  <Text style={styles.cellNum}>
                    {point.totalRating}
                    {delta !== null && delta !== 0 && (
                      <Text style={{ color: deltaColor(delta) }}> {formatDelta(delta)}</Text>
                    )}
                  </Text>
                  <Text style={styles.cellNum}>{point.b50Rating}</Text>
                  <Text style={styles.cellNum}>{point.songCount}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>历史 B50 与补录</Text>
          <Text style={styles.noteInline}>
            已保存历史 B50 {b50Items.length} 份。Diving-Fish 成绩不带游玩日期，以往数据只能从本机快照补录（当前 {snapshotCount} 份快照）；已记录过的时刻不会重复补。
          </Text>
          <View style={styles.buttonRow}>
            <Pressable style={styles.outlineButton} onPress={() => router.push('/b50-history' as any)} disabled={b50Items.length === 0}>
              <Text style={[styles.outlineButtonText, b50Items.length === 0 && styles.disabledText]}>查看历史 B50</Text>
            </Pressable>
            <Pressable style={styles.outlineButton} onPress={() => void handleBackfill()} disabled={backfilling}>
              {backfilling ? <ActivityIndicator size="small" color={Colors.accent.secondary} /> : <Text style={styles.outlineButtonText}>从快照补录</Text>}
            </Pressable>
          </View>
          {!!backfillMessage && <Text style={styles.noteInline}>{backfillMessage}</Text>}
        </View>
        <Text style={styles.note}>每次成功同步 Diving-Fish 成绩记录一个点；同一天 Rating 没变不重复记录。Rating 为 Diving-Fish 账号 Rating，B50 为本机按同口径计算的结果。从快照补录的 B50 按当前曲库重算。</Text>
      </ScrollView>
      {shareVisible && shareData && (
        <View style={styles.shareLayer}>
          <View style={styles.rangeRow}>
            {RANGE_OPTIONS.map(([value, label]) => (
              <Pressable key={value} style={[styles.rangeChip, shareRange === value && styles.rangeChipActive]} onPress={() => setShareRange(value)}>
                <Text style={[styles.rangeChipText, shareRange === value && styles.rangeChipTextActive]}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <ShareCardOverlay
            key={shareRange}
            visible
            fileName={shareCardFileName('MaiMate-rating-history')}
            readinessDelayMs={300}
            onClose={() => setShareVisible(false)}
            card={renderRatingHistoryShareCard(shareData, rangeLabel, profile?.nickname || profile?.username)}
            fallbackText={formatRatingHistoryShareText(shareData, rangeLabel)}
          />
        </View>
      )}
    </View>
  );
}

function StatCell({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.statCell}>
      <Text style={[styles.statValue, color ? { color } : null]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  shareText: { fontSize: 14, fontWeight: '800', color: Colors.accent.primary, paddingHorizontal: 6 },
  shareLayer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 30, elevation: 30 },
  rangeRow: { position: 'absolute', top: 14, left: 0, right: 0, zIndex: 40, elevation: 40, flexDirection: 'row', justifyContent: 'center', gap: 8 },
  rangeChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: Colors.border.light, backgroundColor: Colors.bg.secondary },
  rangeChipActive: { borderColor: Colors.accent.primary, backgroundColor: `${Colors.accent.primary}22` },
  rangeChipText: { fontSize: 12, color: Colors.text.secondary },
  rangeChipTextActive: { color: Colors.accent.primary, fontWeight: '800' },
  root: { flex: 1, backgroundColor: Colors.bg.primary },
  content: { padding: 14, gap: 12, paddingBottom: 40 },
  headline: { alignItems: 'flex-start', gap: 2, paddingHorizontal: 4 },
  headlineLabel: { fontSize: 11, color: Colors.text.muted },
  headlineValue: { fontSize: 34, fontWeight: '900', color: Colors.text.primary },
  headlineSub: { fontSize: 11, color: Colors.text.secondary },
  card: { backgroundColor: Colors.bg.secondary, borderRadius: 12, padding: 10, gap: 6, borderWidth: 1, borderColor: Colors.border.light },
  cardTitle: { fontSize: 13, fontWeight: '800', color: Colors.text.primary, marginBottom: 2 },
  hint: { fontSize: 11, color: Colors.text.muted, textAlign: 'center' },
  statsRow: { flexDirection: 'row', gap: 8 },
  statCell: { flex: 1, backgroundColor: Colors.bg.secondary, borderRadius: 10, paddingVertical: 10, alignItems: 'center', borderWidth: 1, borderColor: Colors.border.light },
  statValue: { fontSize: 16, fontWeight: '900', color: Colors.text.primary },
  statLabel: { fontSize: 10, color: Colors.text.muted, marginTop: 2 },
  tableRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 5, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.border.light },
  tableHead: { paddingTop: 0 },
  headText: { fontSize: 10, fontWeight: '800', color: Colors.text.muted },
  cellTime: { flex: 1.3, fontSize: 12, color: Colors.text.secondary },
  cellNum: { flex: 1, fontSize: 12, fontWeight: '700', color: Colors.text.primary, textAlign: 'right' },
  note: { fontSize: 10, lineHeight: 16, color: Colors.text.muted, paddingHorizontal: 4 },
  noteInline: { fontSize: 11, lineHeight: 17, color: Colors.text.secondary },
  buttonRow: { flexDirection: 'row', gap: 8 },
  outlineButton: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 34, borderRadius: 9, borderWidth: 1, borderColor: Colors.accent.secondary },
  outlineButtonText: { fontSize: 12, fontWeight: '700', color: Colors.accent.secondary },
  disabledText: { color: Colors.text.muted },
});

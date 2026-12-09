/**
 * v1.20.0：历史 B50（只读）。从 Rating 历史页点曲线或某条记录进入，也可在页内切换日期、
 * 选另一天对比「新进 / 掉出 / 提升」的曲目。数据来自 b50-history（每次同步保存，或从快照补录）。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Colors, DifficultyLabels } from '../src/constants';
import { RatingEntryRow, b50ToUnified } from '../src/components/RatingGrid';
import { useMusicStore } from '../src/store';
import { useB50HistoryStore } from '../src/store/b50-history-store';
import {
  compareB50Records,
  expandB50Record,
  type B50Comparison,
  type B50HistoryEntry,
  type B50HistoryRecord,
} from '../src/data/b50-history';

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

export default function B50HistoryPage() {
  const params = useLocalSearchParams<{ id?: string }>();
  const rawData = useMusicStore(state => state.rawData);
  const items = useB50HistoryStore(state => state.items);
  const loaded = useB50HistoryStore(state => state.loaded);
  const load = useB50HistoryStore(state => state.load);
  const getRecord = useB50HistoryStore(state => state.get);

  const [selectedId, setSelectedId] = useState<string | null>(typeof params.id === 'string' ? params.id : null);
  const [record, setRecord] = useState<B50HistoryRecord | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<B50Comparison | null>(null);
  const [picking, setPicking] = useState<'none' | 'date' | 'compare'>('none');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  useEffect(() => {
    if (!selectedId && items.length > 0) setSelectedId(items[0].id);
  }, [items, selectedId]);

  useEffect(() => {
    if (!selectedId) return undefined;
    let cancelled = false;
    setError(null);
    getRecord(selectedId)
      .then(value => { if (!cancelled) setRecord(value); })
      .catch(() => { if (!cancelled) setError('这份 B50 记录读取失败'); });
    return () => { cancelled = true; };
  }, [selectedId, getRecord]);

  useEffect(() => {
    if (!compareId || !record) {
      setComparison(null);
      return undefined;
    }
    let cancelled = false;
    getRecord(compareId).then(other => {
      if (cancelled) return;
      const [before, after] = Date.parse(other.at) <= Date.parse(record.at) ? [other, record] : [record, other];
      setComparison(compareB50Records(before, after, rawData));
    }).catch(() => { if (!cancelled) setError('对比的记录读取失败'); });
    return () => { cancelled = true; };
  }, [compareId, record, rawData, getRecord]);

  const musicByKey = useMemo(() => new Map(rawData.map(music => [`${music.id}:${music.type}`, music])), [rawData]);
  const expanded = useMemo(() => (record ? expandB50Record(record, rawData) : null), [record, rawData]);
  const compareMeta = items.find(item => item.id === compareId) ?? null;

  const openSong = (entry: { songId: string; musicType: 'SD' | 'DX'; difficultyIndex: number }) => {
    const music = musicByKey.get(`${entry.songId}:${entry.musicType}`);
    if (!music) return;
    router.push({ pathname: '/song/[id]' as any, params: { id: music.id, type: music.type, difficultyIndex: String(entry.difficultyIndex) } });
  };

  const renderEntries = (entries: B50HistoryEntry[]) => entries.map(entry => {
    const unified = b50ToUnified(entry);
    return (
      <RatingEntryRow
        key={unified.key}
        entry={unified}
        music={musicByKey.get(`${entry.songId}:${entry.musicType}`)}
        allSongs={rawData}
        onPress={() => openSong(entry)}
      />
    );
  });

  const renderDateList = (onPick: (id: string) => void, excludeId?: string | null) => (
    <View style={styles.dateList}>
      {items.filter(item => item.id !== excludeId).map(item => (
        <Pressable key={item.id} style={[styles.dateRow, item.id === selectedId && styles.dateRowActive]} onPress={() => onPick(item.id)}>
          <Text style={styles.dateText}>{formatDateTime(item.at)}</Text>
          <Text style={styles.dateTotal}>B50 {item.total}{item.source === 'backfill' ? ' · 补录' : ''}</Text>
        </Pressable>
      ))}
    </View>
  );

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: true, title: '历史 B50', headerStyle: { backgroundColor: Colors.bg.primary }, headerTintColor: Colors.text.primary }} />
      <ScrollView contentContainerStyle={styles.content}>
        {loaded && items.length === 0 && (
          <View style={styles.card}>
            <Text style={styles.emptyText}>还没有历史 B50。每次同步成绩都会保存一份；也可以在 Rating 历史页点「从快照补录」，把本机已有快照转成历史 B50。</Text>
          </View>
        )}
        {!loaded && <ActivityIndicator color={Colors.accent.secondary} />}
        {!!error && <Text style={styles.errorText}>{error}</Text>}

        {record && (
          <View style={styles.card}>
            <View style={styles.headerRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.dateTitle}>{formatDateTime(record.at)}</Text>
                <Text style={styles.subText}>
                  B50 {record.total} · B35 {record.oldSum} · B15 {record.newSum}
                  {record.serverRating !== null ? ` · 账号 Rating ${record.serverRating}` : ''}
                </Text>
                {record.source === 'backfill' && <Text style={styles.backfillText}>从本机快照补录：按补录时的曲库重算，版本更新后可能与当时略有出入</Text>}
              </View>
            </View>
            <View style={styles.actionRow}>
              <Pressable style={styles.actionButton} onPress={() => setPicking(picking === 'date' ? 'none' : 'date')}>
                <Text style={styles.actionText}>{picking === 'date' ? '收起日期' : `换一天（共 ${items.length} 份）`}</Text>
              </Pressable>
              <Pressable style={styles.actionButton} onPress={() => setPicking(picking === 'compare' ? 'none' : 'compare')} disabled={items.length < 2}>
                <Text style={[styles.actionText, items.length < 2 && styles.disabledText]}>{compareMeta ? '换对比日期' : '与另一天对比'}</Text>
              </Pressable>
            </View>
            {picking === 'date' && renderDateList(id => { setSelectedId(id); setCompareId(null); setPicking('none'); })}
            {picking === 'compare' && renderDateList(id => { setCompareId(id); setPicking('none'); }, selectedId)}
          </View>
        )}

        {comparison && compareMeta && record && (
          <View style={styles.card}>
            <View style={styles.headerRow}>
              <Text style={styles.cardTitle}>
                对比 {formatDateTime(Date.parse(compareMeta.at) <= Date.parse(record.at) ? compareMeta.at : record.at)} → {formatDateTime(Date.parse(compareMeta.at) <= Date.parse(record.at) ? record.at : compareMeta.at)}
              </Text>
              <Pressable hitSlop={8} onPress={() => setCompareId(null)}><Text style={styles.closeText}>收起</Text></Pressable>
            </View>
            <Text style={styles.subText}>B50 {signed(comparison.totalDelta)} · 新进 {comparison.entered.length} 首 · 掉出 {comparison.left.length} 首 · 提升 {comparison.improved.length} 首</Text>
            <ComparisonSection title="新进 B50" entries={comparison.entered} tone="up" onPress={openSong} />
            <ComparisonSection title="B50 内提升" entries={comparison.improved} tone="up" onPress={openSong} />
            <ComparisonSection title="掉出 B50" entries={comparison.left} tone="down" onPress={openSong} />
          </View>
        )}

        {expanded && (
          <>
            <Text style={styles.sectionTitle}>B15 新曲（{expanded.newEntries.length}）</Text>
            {renderEntries(expanded.newEntries)}
            <Text style={styles.sectionTitle}>B35 旧曲（{expanded.oldEntries.length}）</Text>
            {renderEntries(expanded.oldEntries)}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function ComparisonSection({ title, entries, tone, onPress }: {
  title: string;
  entries: Array<B50HistoryEntry & { ratingDelta?: number; achievementBefore?: number }>;
  tone: 'up' | 'down';
  onPress: (entry: B50HistoryEntry) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <View style={styles.compareSection}>
      <Text style={styles.compareTitle}>{title}</Text>
      {entries.map(entry => (
        <Pressable key={`${entry.musicType}:${entry.songId}:${entry.difficultyIndex}`} style={styles.compareRow} onPress={() => onPress(entry)}>
          <Text style={styles.compareName} numberOfLines={1}>{entry.title}</Text>
          <Text style={styles.compareMeta}>
            {DifficultyLabels[entry.difficultyIndex] || `难度${entry.difficultyIndex}`} · {entry.ds.toFixed(1)} · {entry.achievementBefore !== undefined ? `${entry.achievementBefore.toFixed(4)}% → ` : ''}{entry.achievement.toFixed(4)}%
          </Text>
          <Text style={[styles.compareValue, { color: tone === 'up' ? Colors.functional.success : Colors.functional.danger }]}>
            {entry.ratingDelta !== undefined ? signed(entry.ratingDelta) : entry.rating}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.bg.primary },
  content: { padding: 14, gap: 8, paddingBottom: 40 },
  card: { backgroundColor: Colors.bg.secondary, borderRadius: 12, padding: 12, gap: 8, borderWidth: 1, borderColor: Colors.border.light },
  emptyText: { fontSize: 12, lineHeight: 18, color: Colors.text.secondary },
  errorText: { fontSize: 12, color: Colors.functional.danger },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  dateTitle: { fontSize: 15, fontWeight: '900', color: Colors.text.primary },
  subText: { fontSize: 11, color: Colors.text.secondary, marginTop: 2 },
  backfillText: { fontSize: 10, color: Colors.text.muted, marginTop: 4 },
  actionRow: { flexDirection: 'row', gap: 8 },
  actionButton: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 9, borderWidth: 1, borderColor: Colors.accent.secondary },
  actionText: { fontSize: 11, fontWeight: '700', color: Colors.accent.secondary },
  disabledText: { color: Colors.text.muted },
  dateList: { gap: 4 },
  dateRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: Colors.bg.tertiary },
  dateRowActive: { borderWidth: 1, borderColor: Colors.accent.primary },
  dateText: { fontSize: 12, color: Colors.text.primary },
  dateTotal: { fontSize: 12, fontWeight: '700', color: Colors.text.secondary },
  cardTitle: { flex: 1, fontSize: 12, fontWeight: '800', color: Colors.text.primary },
  closeText: { fontSize: 11, fontWeight: '700', color: Colors.text.muted },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: Colors.text.primary, marginTop: 6 },
  compareSection: { gap: 4 },
  compareTitle: { fontSize: 11, fontWeight: '800', color: Colors.accent.secondary, marginTop: 4 },
  compareRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  compareName: { flex: 1, fontSize: 12, color: Colors.text.primary },
  compareMeta: { fontSize: 10, color: Colors.text.muted },
  compareValue: { width: 40, textAlign: 'right', fontSize: 12, fontWeight: '800' },
});

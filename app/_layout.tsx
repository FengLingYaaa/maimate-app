/**
 * MaiMate Root Layout
 * 根 Stack：(tabs) 主框架 + song 歌曲详情。
 * 详情页压在 Tabs 之上，返回时自然回到进入前的 Tab
 * （修复此前从详情返回总是落在推分计划的问题）。
 */

import React, { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View, Text, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Colors } from '../src/constants';
import { ChangelogOverlay } from '../src/components/ChangelogOverlay';
import { useBilibiliStore, useMusicStore, usePlanStore, useScoreStore, useSettingsStore } from '../src/store';
import { loadStoredAliases } from '../src/api/aliases';
import { loadCustomAliases } from '../src/data/custom-aliases';
import { useLevelStore } from '../src/data/level-store';
import { useRatingHistoryStore } from '../src/store/rating-history-store';
import { useB50HistoryStore } from '../src/store/b50-history-store';
import { runSnapshotBackfillOnce } from '../src/store/snapshot-backfill-runner';

export default function RootLayout() {
  const loadData = useMusicStore(s => s.loadData);
  const loading = useMusicStore(s => s.loading);
  const loadPlan = usePlanStore(s => s.loadPlan);
  const loadScores = useScoreStore(s => s.loadScores);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const loadBilibiliLinks = useBilibiliStore(s => s.loadLinks);
  const musicCount = useMusicStore(s => s.rawData.length);
  const scoresLoaded = useScoreStore(s => s.loaded);

  useEffect(() => {
    loadData();
    loadPlan();
    loadScores();
    loadSettings();
    loadBilibiliLinks();
    // v1.18.0：读入上次手动刷新的别名库（没有则用内置快照）与 Rating 历史。
    void loadStoredAliases();
    void useRatingHistoryStore.getState().load();
    // v1.19.0：本地自定义别名。
    void loadCustomAliases();
    // v1.19.0：定数变更报告。
    void useLevelStore.getState().load();
    // v1.20.0：历史 B50。
    void useB50HistoryStore.getState().load();
  }, []);

  // v1.20.0：曲库与快照都就绪后，从本机快照一次性补录 Rating 历史与历史 B50（失败下次启动再试）。
  useEffect(() => {
    if (musicCount === 0 || !scoresLoaded) return;
    void runSnapshotBackfillOnce().catch(() => undefined);
  }, [musicCount, scoresLoaded]);

  if (loading) {
    return (
      <GestureHandlerRootView style={styles.root}>
        <StatusBar style="light" />
        <View style={styles.loading}>
          <Text style={styles.loadingText}>🎵 正在加载曲库...</Text>
          <Text style={styles.loadingSub}>数据来源: Diving-Fish 舞萌DX查分器</Text>
        </View>
      </GestureHandlerRootView>
    );
  }

  return (
    <GestureHandlerRootView style={styles.root}>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: Colors.bg.primary },
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="song" />
        <Stack.Screen name="b50" />
        <Stack.Screen name="rating-target" options={{ headerShown: true, title: '目标 Rating', headerStyle: { backgroundColor: Colors.bg.primary }, headerTintColor: Colors.text.primary, contentStyle: { backgroundColor: Colors.bg.primary } }} />
        <Stack.Screen name="b50-history" options={{ headerShown: true, title: '历史 B50', headerStyle: { backgroundColor: Colors.bg.primary }, headerTintColor: Colors.text.primary, contentStyle: { backgroundColor: Colors.bg.primary } }} />
        <Stack.Screen name="rating-history" options={{ headerShown: true, title: 'Rating 历史', headerStyle: { backgroundColor: Colors.bg.primary }, headerTintColor: Colors.text.primary, contentStyle: { backgroundColor: Colors.bg.primary } }} />
        <Stack.Screen
          name="snapshots"
          options={{
            headerShown: true,
            title: '快照管理',
            headerStyle: { backgroundColor: Colors.bg.primary },
            headerTintColor: Colors.text.primary,
            contentStyle: { backgroundColor: Colors.bg.primary },
          }}
        />
      </Stack>
      {/* v1.16.1：新版本首次启动的更新日志浮层，覆盖在最上层。 */}
      <ChangelogOverlay />
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: {
    flex: 1,
    backgroundColor: Colors.bg.primary,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text.primary,
  },
  loadingSub: {
    fontSize: 12,
    color: Colors.text.muted,
  },
});

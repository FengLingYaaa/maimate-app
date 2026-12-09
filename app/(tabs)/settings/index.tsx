import React, { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, ToastAndroid, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Colors } from '../../../src/constants';
import { useScoreStore, useSettingsStore } from '../../../src/store';
import { MUSIC_PLATFORM_OPTIONS, getSortLabel } from '../../../src/data/settings-options';
import { measureStorageBreakdown, clearCovers, clearOtherCache, formatBytes, type StorageBreakdown } from '../../../src/data/storage-usage';
import { diagnoseScoreImportEndpoints } from '../../../src/data/score-import-diagnostics';
import { refreshAliasLibrary } from '../../../src/api/aliases';
import { getActiveAliasLibraryInfo, getCustomAliasMap } from '../../../src/data/song-aliases';
import { clearCustomAliases, countCustomAliases } from '../../../src/data/custom-aliases';
import { syncReportToast } from '../../../src/data/sync-report';
import { SyncReportCard } from '../../../src/components/SyncReportCard';
import { estimateSnapshotStorage } from '../../../src/data/snapshot-codec';

/** v1.18.0：轻提示（Android 原生 Toast，其它平台退回 Alert）。 */
function showToast(message: string): void {
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT);
  else Alert.alert('', message);
}

export default function SettingsPage() {
  const router = useRouter();
  const settings = useSettingsStore(s => s.settings);
  const updateSettings = useSettingsStore(s => s.updateSettings);
  const resetSettings = useSettingsStore(s => s.resetSettings);
  const tokenConfigured = useScoreStore(s => s.tokenConfigured);
  const sync = useScoreStore(s => s.sync);
  const verifyAndSaveToken = useScoreStore(s => s.verifyAndSaveToken);
  const clearToken = useScoreStore(s => s.clearToken);
  const syncScores = useScoreStore(s => s.syncScores);
  const clearScores = useScoreStore(s => s.clearScores);
  const snapshots = useScoreStore(s => s.snapshots);
  const snapshotBytes = useScoreStore(s => s.snapshotBytes);
  const trimSnapshots = useScoreStore(s => s.trimSnapshots);
  const lastSyncReport = useScoreStore(s => s.lastSyncReport);
  // v1.19.0：同步成功且 Rating 上涨时弹 Toast；失败 / Token 无效 / 没涨不弹。
  const handleSyncScores = async () => {
    await syncScores();
    const state = useScoreStore.getState();
    if (state.sync.status !== 'success') return;
    const report = state.lastSyncReport;
    if (!report || report.syncedAt !== state.sync.lastSyncedAt) return;
    const toast = syncReportToast(report);
    if (toast) showToast(toast);
  };
  // v1.19.0：本地自定义别名计数（进入页面时读取）。
  const [customAliasCount, setCustomAliasCount] = useState(() => countCustomAliases(getCustomAliasMap()));
  useEffect(() => {
    setCustomAliasCount(countCustomAliases(getCustomAliasMap()));
  }, []);
  const handleClearCustomAliases = () => {
    Alert.alert('清空自定义别名', `删除本机保存的 ${customAliasCount} 条自定义别名？Yuzu 别名不受影响。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: async () => {
          await clearCustomAliases();
          setCustomAliasCount(0);
          showToast('已清空自定义别名');
        },
      },
    ]);
  };
  // v1.18.0：别名库手动刷新。
  const [aliasInfo, setAliasInfo] = useState(() => getActiveAliasLibraryInfo());
  const [aliasRefreshing, setAliasRefreshing] = useState(false);
  const handleRefreshAliases = async () => {
    if (aliasRefreshing) return;
    setAliasRefreshing(true);
    try {
      await refreshAliasLibrary();
      const info = getActiveAliasLibraryInfo();
      setAliasInfo(info);
      showToast(`别名库已更新：${info.songCount} 首 / ${info.aliasCount} 条`);
    } catch {
      setAliasInfo(getActiveAliasLibraryInfo());
      showToast('别名库更新失败，已用上次缓存的别名');
    } finally {
      setAliasRefreshing(false);
    }
  };
  useEffect(() => {
    // 启动时异步读入的缓存别名库可能晚于本页首帧，进入页面时再取一次。
    setAliasInfo(getActiveAliasLibraryInfo());
  }, []);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenMessage, setTokenMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  // v1.15.0：快照保留数量设置（1–1000，默认 20），修改时警告存储占用。
  const [snapshotLimitInput, setSnapshotLimitInput] = useState(String(settings.snapshotLimit));
  // v1.16.5：存储占用分析。
  const [storageUsage, setStorageUsage] = useState<StorageBreakdown | null>(null);

  useEffect(() => {
    let cancelled = false;
    measureStorageBreakdown()
      .then(usage => {
        if (!cancelled) setStorageUsage(usage);
      })
      .catch(() => {
        if (!cancelled) setStorageUsage({ dataBytes: 0, coverBytes: 0, coverCount: 0, coverThumbCount: 0, coverFullCount: 0, otherBytes: 0, otherItems: [] });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** v1.16.5：清理曲绘缓存并刷新占用显示。 */
  const handleClearCovers = async () => {
    await clearCovers();
    try {
      setStorageUsage(await measureStorageBreakdown());
    } catch {
      // 刷新失败保持旧值。
    }
  };

  /** v1.16.6：清理其它缓存（旧版残留等）并刷新占用显示。 */
  const handleClearOtherCache = async () => {
    await clearOtherCache();
    try {
      setStorageUsage(await measureStorageBreakdown());
    } catch {
      // 刷新失败保持旧值。
    }
  };

  useEffect(() => {
    setSnapshotLimitInput(String(settings.snapshotLimit));
  }, [settings.snapshotLimit]);

  const commitSnapshotLimit = () => {
    const parsed = Number.parseInt(snapshotLimitInput, 10);
    if (!Number.isFinite(parsed)) {
      setSnapshotLimitInput(String(settings.snapshotLimit));
      return;
    }
    const next = Math.max(1, Math.min(1000, Math.round(parsed)));
    setSnapshotLimitInput(String(next));
    if (next === settings.snapshotLimit) return;
    if (next > settings.snapshotLimit) {
      Alert.alert(
        '提高快照保留数量',
        `将保留最近 ${next} 次快照（当前 ${settings.snapshotLimit} 次）。快照只保存在本机，存满约占 ${formatBytes(estimateSnapshotStorage(snapshots, next, sync.recordCount))}（估算），确定继续？`,
        [
          { text: '取消', style: 'cancel' },
          { text: '确定', onPress: () => void updateSettings({ snapshotLimit: next }) },
        ],
      );
    } else {
      Alert.alert(
        '降低快照保留数量',
        `将只保留最近 ${next} 次快照，超出的旧快照会立即删除。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '确定',
            onPress: () => {
              void updateSettings({ snapshotLimit: next });
              void trimSnapshots(next).catch(() => undefined);
            },
          },
        ],
      );
    }
  };



  useEffect(() => {
    if (tokenConfigured) setTokenInput('');
  }, [tokenConfigured]);

  const handleVerify = async () => {
    if (!tokenInput.trim()) {
      setTokenMessage('请粘贴 Token 或完整 Shadowrocket 链接');
      return;
    }
    setWorking(true);
    setTokenMessage(null);
    try {
      await verifyAndSaveToken(tokenInput);
      setTokenInput('');
      setTokenMessage('Token 验证成功，已安全保存到设备。现在可以点击“立即同步成绩”。');
    } catch (error) {
      const tokenError = error instanceof Error ? error.message : 'Token 验证失败';
      setTokenMessage(`${tokenError}\nToken 已隐藏。可点击下方诊断按钮检查端点连通性（诊断不会发送已保存的真实 Token）。`);
    } finally {
      setWorking(false);
    }
  };

  const handleDiagnoseToken = async () => {
    setWorking(true);
    setTokenMessage(null);
    try {
      const results = await diagnoseScoreImportEndpoints();
      const lines = results.map(result => {
        const endpoint = result.endpoint.endsWith('/validate') ? 'Import-Token 验证端点' : 'Import-Token 成绩记录端点';
        if (result.kind === 'invalid-token') return `${endpoint}可达；诊断占位 Token 被正确拒绝（400）。网络正常，诊断不会验证或发送已保存 Token。`;
        if (result.kind === 'blocked') return `${endpoint}返回 403：可能被网络、地区策略或服务端访问规则拦截。`;
        if (result.kind === 'rate-limited') return `${endpoint}触发 HTTP 429 限流；请稍后再试。`;
        if (result.kind === 'server-error') return `${endpoint}返回服务器错误 ${result.status}，请稍后重试。`;
        if (result.kind === 'unexpected-success') return `${endpoint}对诊断占位 Token 返回 ${result.status}；请停止诊断并检查服务响应。`;
        if (result.kind === 'network-error') return `${endpoint}无法连接或请求超时；请检查网络、DNS、VPN/代理或稍后再试。`;
        return `${endpoint}返回 HTTP ${result.status}${result.message ? `：${result.message}` : ''}。`;
      });
      setTokenMessage(lines.join('\n'));
    } catch {
      setTokenMessage('诊断未完成。请检查网络后重试；诊断不会读取或发送已保存的用户 Token。');
    } finally {
      setWorking(false);
    }
  };

  const handleClearToken = () => {
    Alert.alert('删除成绩 Token', '删除后不会影响 Diving-Fish 账户，只会停止 MaiMate 的成绩读取。', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: async () => {
        await clearToken();
        setTokenMessage('Token 已从本机删除');
      } },
    ]);
  };

  const handleClearScores = () => {
    Alert.alert('清除本地成绩', '只删除 MaiMate 本机保存的成绩，不会修改 Diving-Fish 账户。', [
      { text: '取消', style: 'cancel' },
      { text: '清除', style: 'destructive', onPress: async () => {
        await clearScores();
        setTokenMessage('本地成绩已清除');
      } },
    ]);
  };

  const handleReset = () => {
    Alert.alert('恢复默认设置', '显示偏好会恢复为默认值，计划和成绩不会受到影响。', [
      { text: '取消', style: 'cancel' },
      { text: '恢复', style: 'destructive', onPress: () => void resetSettings() },
    ]);
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>⚙️ 个人设置</Text>
      <Text style={styles.subtitle}>偏好设置只保存在本机；成绩 Token 使用系统安全存储。</Text>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>显示偏好</Text>
        <SettingRow title="显示国区版本名" description="同时保留并显示 Diving-Fish 原始版本名" value={settings.showChinaVersion} onChange={value => void updateSettings({ showChinaVersion: value })} />
        <SettingRow title="显示目标 Rating" description="在推分计划中显示按官方定数计算的目标值" value={settings.showProjectedRating} onChange={value => void updateSettings({ showProjectedRating: value })} />
        <Pressable style={styles.preferenceRow} onPress={() => router.push('/settings/music-platform' as any)}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>默认音乐平台</Text>
            <Text style={styles.preferenceDescription}>歌曲详情页的音乐搜索默认打开平台</Text>
          </View>
          <Text style={styles.valueButtonText}>{MUSIC_PLATFORM_OPTIONS.find(option => option.value === settings.defaultMusicPlatform)?.label || '网易云音乐'}　›</Text>
        </Pressable>
        <Pressable style={styles.preferenceRow} onPress={() => router.push('/settings/sort' as any)}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>默认排序</Text>
            <Text style={styles.preferenceDescription}>曲库打开后可在筛选栏中临时切换</Text>
          </View>
          <Text style={styles.valueButtonText}>{getSortLabel(settings.defaultSort.mode)}　›</Text>
        </Pressable>
        <Pressable style={styles.preferenceRow} onPress={() => router.push('/settings/detail-boards' as any)}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>详情页板块</Text>
            <Text style={styles.preferenceDescription}>调整歌曲详情页板块顺序与默认折叠状态</Text>
          </View>
          <Text style={styles.valueButtonText}>›</Text>
        </Pressable>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Diving-Fish 成绩导入</Text>
        <Text style={styles.preferenceDescription}>请粘贴官网生成的成绩导入 Import-Token（不是网页登录 Token）；验证通过后才会保存在本机安全存储中。</Text>
        <TextInput
          style={styles.tokenInput}
          value={tokenInput}
          onChangeText={setTokenInput}
          placeholder={tokenConfigured ? '已配置 Import-Token；粘贴新 Token 可替换' : '粘贴成绩导入 Import-Token'}
          placeholderTextColor={Colors.text.muted}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
        <Pressable style={[styles.primaryButton, working && styles.disabled]} disabled={working} onPress={() => void handleVerify()}>
          <Text style={styles.primaryButtonText}>{working ? '验证中…' : tokenConfigured ? '验证并替换 Import-Token' : '验证并保存 Import-Token'}</Text>
        </Pressable>
        {tokenConfigured && <Text style={styles.configuredText}>状态：已配置（Token 内容已隐藏）</Text>}
        {!!tokenMessage && <Text style={styles.messageText}>{tokenMessage}</Text>}
        <View style={styles.buttonRow}>
          <Pressable style={styles.secondaryButton} disabled={working} onPress={() => void handleSyncScores()}>
            <Text style={styles.secondaryButtonText}>{sync.status === 'syncing' ? '同步中…' : '立即同步成绩'}</Text>
          </Pressable>
          <Pressable style={styles.dangerButton} disabled={working} onPress={handleClearToken}>
            <Text style={styles.dangerButtonText}>删除 Token</Text>
          </Pressable>
        </View>
        {/* v1.19.0：本次同步战报（只保留最新一次；取代原「最近成绩变化」原始 chartKey 列表）。 */}
        {lastSyncReport && (
          <SyncReportCard
            report={lastSyncReport}
            onOpenB50={() => router.push('/b50' as any)}
            onOpenHistory={() => router.push('/rating-history' as any)}
            onOpenSong={ref => router.push({ pathname: '/song/[id]' as any, params: { id: ref.songId, type: ref.musicType, difficultyIndex: String(ref.difficultyIndex) } })}
          />
        )}
        <Pressable style={[styles.secondaryButton, working && styles.disabled]} disabled={working} onPress={() => void handleDiagnoseToken()}>
          <Text style={styles.secondaryButtonText}>{working ? '请求处理中…' : '诊断成绩连接（不发送已保存 Token）'}</Text>
        </Pressable>
        <View style={styles.snapshotLimitRow}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>快照保留数量</Text>
            <Text style={styles.preferenceDescription}>
              1–1000 次（默认 500）；精简 + 增量存储。当前 {snapshots.length} 份占用 {formatBytes(snapshotBytes)}，存满 {settings.snapshotLimit} 份约 {formatBytes(estimateSnapshotStorage(snapshots, settings.snapshotLimit, sync.recordCount))}（估算）
            </Text>
          </View>
          <TextInput
            style={styles.snapshotLimitInput}
            value={snapshotLimitInput}
            onChangeText={setSnapshotLimitInput}
            onBlur={commitSnapshotLimit}
            onSubmitEditing={commitSnapshotLimit}
            keyboardType="number-pad"
            maxLength={4}
          />
        </View>
        <Pressable style={styles.snapshotLimitRow} onPress={() => void updateSettings({ autoSinkAchieved: !settings.autoSinkAchieved })}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>新达标自动沉底</Text>
            <Text style={styles.preferenceDescription}>只有已有成绩低于目标且本次同步达到目标的曲目会在手动顺序中移动一次到列表末尾；评分/筛选排序不受影响</Text>
          </View>
          <Text style={[styles.valueButtonText, { color: settings.autoSinkAchieved ? Colors.functional.success : Colors.text.muted }]}>
            {settings.autoSinkAchieved ? '开' : '关'}
            </Text>
        </Pressable>
        <View style={styles.syncCard}>
          <Text style={styles.syncTitle}>同步状态：{getSyncLabel(sync.status)}</Text>
          <Text style={styles.syncText}>本地记录：{sync.recordCount} 条</Text>
          <Text style={styles.syncText}>Diving-Fish Rating：{sync.serverRating ?? '—'}</Text>
           <Text style={styles.syncText}>本次变化：{sync.changedCount} 条（不是游玩次数）</Text>
           <Text style={styles.syncText}>本地快照：{snapshots.length} 次（最多保留最近 {settings.snapshotLimit} 次）</Text>
          <Text style={styles.syncText}>上次同步：{sync.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleString() : '尚未同步'}</Text>
          {!!sync.message && <Text style={styles.messageText}>{sync.message}</Text>}
        </View>
         <Pressable style={styles.secondaryButton} onPress={handleClearScores}>
          <Text style={styles.secondaryButtonText}>清除本地成绩</Text>
        </Pressable>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>曲目别名库</Text>
        <Text style={styles.preferenceDescription}>别名来自 Yuzu 别名库（社区投票），用于曲库搜索、拍照识别和详情页。应用内置一份快照，离线也能用；手动刷新获取最新别名。</Text>
        <View style={styles.syncCard}>
          <Text style={styles.syncText}>当前使用：{aliasInfo.source === 'refreshed' ? '手动刷新的别名库' : '内置快照'}</Text>
          <Text style={styles.syncText}>收录：{aliasInfo.songCount} 首 / {aliasInfo.aliasCount} 条</Text>
          <Text style={styles.syncText}>更新时间：{new Date(aliasInfo.updatedAt).toLocaleString()}</Text>
          <Text style={styles.syncText}>我的自定义别名：{customAliasCount} 条（仅保存在本机，在歌曲详情页添加）</Text>
        </View>
        {customAliasCount > 0 && (
          <Pressable style={styles.secondaryButton} onPress={handleClearCustomAliases}>
            <Text style={styles.secondaryButtonText}>清空自定义别名</Text>
          </Pressable>
        )}
        <Pressable style={[styles.secondaryButton, aliasRefreshing && styles.disabled]} disabled={aliasRefreshing} onPress={() => void handleRefreshAliases()}>
          <Text style={styles.secondaryButtonText}>{aliasRefreshing ? '正在更新别名库…' : '刷新别名库'}</Text>
        </Pressable>
      </View>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>数据与隐私</Text>
        <Text style={styles.securityNote}>曲库、推分计划和已导入成绩默认保存在本机。删除 Token 不会删除成绩；清除本地成绩不会影响服务器。</Text>
        {/* v1.16.6：存储占用分析（曲绘 size 用新 File API 统计）。 */}
        <View style={styles.storageCard}>
          <Text style={styles.storageTitle}>存储占用</Text>
          {storageUsage === null ? (
            <Text style={styles.storageValue}>正在计算…</Text>
          ) : (
            <>
              <View style={styles.storageRow}>
                <View style={styles.storageText}>
                  <Text style={styles.storageName}>应用本体</Text>
                  <Text style={styles.storageValue}>APK 约 59.4 MB；系统显示 ~120 MB 为安装后解压体积，不可清理</Text>
                </View>
              </View>
              <View style={styles.storageRow}>
                <View style={styles.storageText}>
                  <Text style={styles.storageName}>成绩与计划数据</Text>
                  <Text style={styles.storageValue}>{formatBytes(storageUsage.dataBytes)}</Text>
                </View>
                <Pressable style={styles.storageClearBtn} onPress={handleClearScores}>
                  <Text style={styles.storageClearText}>清理</Text>
                </Pressable>
              </View>
              <View style={styles.storageRow}>
                <View style={styles.storageText}>
                  <Text style={styles.storageName}>曲绘缓存</Text>
                  <Text style={styles.storageValue}>{formatBytes(storageUsage.coverBytes)} · 缩略图 {storageUsage.coverThumbCount} 张 · 原图 {storageUsage.coverFullCount} 张</Text>
                </View>
                <Pressable style={styles.storageClearBtn} onPress={() => void handleClearCovers()}>
                  <Text style={styles.storageClearText}>清理</Text>
                </Pressable>
              </View>
              <View style={styles.storageRow}>
                <View style={styles.storageText}>
                  <Text style={styles.storageName}>其它缓存（系统图片缓存等）</Text>
                  <Text style={styles.storageValue}>{formatBytes(storageUsage.otherBytes)}</Text>
                  {storageUsage.otherItems?.filter(item => item.bytes >= 1024).slice(0, 3).map(item => (
                    <Text key={item.name} style={styles.storageSubItem}>
                      · {item.name}: {formatBytes(item.bytes)}
                    </Text>
                  ))}
                </View>
                <Pressable style={styles.storageClearBtn} onPress={() => void handleClearOtherCache()}>
                  <Text style={styles.storageClearText}>清理</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
        <Pressable style={styles.preferenceRow} onPress={() => router.push('/settings/data-backup' as any)}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>数据备份与恢复</Text>
            <Text style={styles.preferenceDescription}>导出完整备份或从 JSON 文件恢复本机数据</Text>
          </View>
          <Text style={styles.valueButtonText}>›</Text>
        </Pressable>
        <Pressable style={styles.preferenceRow} onPress={() => router.push('/settings/export-csv' as any)}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>导出成绩 CSV</Text>
            <Text style={styles.preferenceDescription}>把已导入的成绩导出为 CSV 文件，方便在电脑上分析</Text>
          </View>
          <Text style={styles.valueButtonText}>›</Text>
        </Pressable>
        <Pressable style={styles.preferenceRow} onPress={() => router.push('/settings/update' as any)}>
          <View style={styles.preferenceText}>
            <Text style={styles.preferenceTitle}>检查更新</Text>
            <Text style={styles.preferenceDescription}>检查并下载最新版本 MaiMate APK</Text>
          </View>
          <Text style={styles.valueButtonText}>›</Text>
        </Pressable>
        <Pressable style={styles.resetButton} onPress={handleReset}>
          <Text style={styles.resetButtonText}>恢复默认显示设置</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

function SettingRow({ title, description, value, onChange }: { title: string; description: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <View style={styles.preferenceRow}>
      <View style={styles.preferenceText}>
        <Text style={styles.preferenceTitle}>{title}</Text>
        <Text style={styles.preferenceDescription}>{description}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ false: Colors.bg.tertiary, true: Colors.accent.primary }} thumbColor={Colors.text.primary} />
    </View>
  );
}

function getSyncLabel(status: 'idle' | 'syncing' | 'success' | 'invalid' | 'error'): string {
  return ({ idle: '未同步', syncing: '同步中', success: '成功', invalid: 'Token 无效', error: '失败' })[status];
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.bg.primary },
  content: { padding: 16, paddingTop: 48, paddingBottom: 90, gap: 12 },
  title: { fontSize: 26, fontWeight: '800', color: Colors.text.primary },
  subtitle: { fontSize: 12, color: Colors.text.muted },
  section: { padding: 14, borderRadius: 16, backgroundColor: Colors.bg.secondary, gap: 10 },
  storageCard: {
    marginTop: 10, borderRadius: 12, borderWidth: 1, borderColor: Colors.border.light,
    backgroundColor: Colors.bg.secondary, padding: 12, gap: 10,
  },
  storageTitle: { fontSize: 13, fontWeight: '900', color: Colors.text.primary },
  storageRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  storageText: { flex: 1 },
  storageName: { fontSize: 12.5, fontWeight: '800', color: Colors.text.primary },
  storageSubItem: { fontSize: 10, color: Colors.text.muted, marginTop: 2 },
  storageValue: { fontSize: 11, color: Colors.text.muted, marginTop: 1 },
  storageClearBtn: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8,
    backgroundColor: Colors.bg.tertiary, borderWidth: 1, borderColor: Colors.border.medium,
  },
  storageClearText: { fontSize: 11.5, fontWeight: '800', color: Colors.functional.danger },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: Colors.text.primary },
  preferenceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 4 },
  toolButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 10, borderRadius: 10, backgroundColor: Colors.bg.tertiary },
  preferenceText: { flex: 1, gap: 2 },
  preferenceTitle: { fontSize: 13, fontWeight: '700', color: Colors.text.primary },
  preferenceDescription: { fontSize: 11, lineHeight: 16, color: Colors.text.muted },
  valueButton: { maxWidth: 150, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, backgroundColor: Colors.bg.tertiary },
  valueButtonText: { fontSize: 11, color: Colors.accent.secondary, fontWeight: '700' },
  securityNote: { fontSize: 11, lineHeight: 17, color: Colors.text.muted },
  tokenInput: { minHeight: 46, paddingHorizontal: 12, borderRadius: 10, backgroundColor: Colors.bg.tertiary, color: Colors.text.primary, borderWidth: 1, borderColor: Colors.border.light },
  primaryButton: { alignItems: 'center', paddingVertical: 12, borderRadius: 10, backgroundColor: Colors.accent.primary },
  primaryButtonText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  disabled: { opacity: 0.5 },
  configuredText: { fontSize: 11, color: Colors.functional.success },
  messageText: { fontSize: 11, lineHeight: 16, color: Colors.functional.warning },
  buttonRow: { flexDirection: 'row', gap: 8 },
  snapshotLimitRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  snapshotLimitInput: {
    width: 72, minHeight: 40, paddingHorizontal: 10, borderRadius: 9,
    backgroundColor: Colors.bg.tertiary, color: Colors.text.primary,
    borderWidth: 1, borderColor: Colors.border.light, textAlign: 'center', fontSize: 13, fontWeight: '800',
  },
  secondaryButton: { flex: 1, alignItems: 'center', paddingVertical: 11, borderRadius: 10, backgroundColor: Colors.bg.tertiary, borderWidth: 1, borderColor: Colors.border.medium },
  secondaryButtonText: { fontSize: 12, fontWeight: '700', color: Colors.accent.secondary },
  dangerButton: { alignItems: 'center', paddingHorizontal: 14, justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: `${Colors.functional.danger}66` },
  dangerButtonText: { fontSize: 12, fontWeight: '700', color: Colors.functional.danger },
  syncCard: { padding: 10, borderRadius: 10, backgroundColor: Colors.bg.tertiary, gap: 3 },
  syncTitle: { fontSize: 12, fontWeight: '800', color: Colors.text.primary },
  syncText: { fontSize: 11, color: Colors.text.secondary },
  resetButton: { alignItems: 'center', paddingVertical: 11, borderRadius: 10, borderWidth: 1, borderColor: Colors.border.medium },
  resetButtonText: { fontSize: 12, color: Colors.text.secondary, fontWeight: '700' },
});

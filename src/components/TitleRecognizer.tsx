import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { CameraType } from 'expo-image-picker';
import TextRecognition, { TextRecognitionScript } from '@react-native-ml-kit/text-recognition';
import { Colors, DifficultyLabels } from '../constants';
import {
  classifyMatchConfidence,
  describeMatchReason,
  hasMatchedAlias,
  matchSongTitlesForImage,
  mergePerImageTopMatches,
  topMatchesForImage,
  type MatchConfidence,
  type TitleMatch,
} from '../data/title-search';
import { appendPendingImages, applyImageMatches, describeOcrProgress } from '../data/ocr-session';
import { usePlanStore } from '../store';
import type { MusicData } from '../data/types';

interface Props {
  visible: boolean;
  rawData: MusicData[];
  onClose: () => void;
  onOpenSong: (music: MusicData) => void;
}

interface ImageTextResult {
  uri: string;
  text: string;
}

const MAX_IMAGES = 10;

function matchKey(music: MusicData): string {
  return `${music.type}:${music.id}`;
}

function getQuickAddDifficulty(music: MusicData): number | null {
  const count = Math.min(music.charts.length, music.level.length);
  return count > 0 ? count - 1 : null;
}

export function TitleRecognizer({ visible, rawData, onClose, onOpenSong }: Props) {
  const [imageUris, setImageUris] = useState<string[]>([]);
  const [imageTexts, setImageTexts] = useState<ImageTextResult[]>([]);
  // v1.16.7：每张图自己的匹配结果——删除/新增图只改一张图的候选，再合并，零全量重扫。
  const [perImageMatches, setPerImageMatches] = useState<Map<string, TitleMatch[]>>(new Map());
  const [status, setStatus] = useState('可连续拍摄，或从相册选择多张图片');
  const [working, setWorking] = useState(false);
  const [planFeedback, setPlanFeedback] = useState<string | null>(null);
  // v1.16.7：OCR 原始文字默认折叠，点击展开（减少渲染开销与视觉噪音）。
  const [ocrExpanded, setOcrExpanded] = useState(false);
  const preserveResultsOnClose = useRef(false);
  // v1.20.0：识别期间被删除的图，以及会话代号（清空/关闭 +1），用于丢弃迟到结果。
  const removedUris = useRef(new Set<string>());
  const sessionGeneration = useRef(0);
  const addEntry = usePlanStore(s => s.addEntry);
  const isInPlan = usePlanStore(s => s.isInPlan);
  const planLoaded = usePlanStore(s => s.loaded);

  // v1.19.0：每张图用户选中的候选（type:id）；未选时高置信度图默认第 1 名。
  const [selectedByImage, setSelectedByImage] = useState<Map<string, string>>(new Map());
  const [expandedImages, setExpandedImages] = useState<Set<string>>(new Set());

  /** v1.19.0：逐图取前 5 → 合并去重（每张图的第 1 名都保留，不再全局截断成前 5）。 */
  const mergedMatches = React.useMemo(
    () => mergePerImageTopMatches(imageUris.map(uri => perImageMatches.get(uri) ?? [])),
    [imageUris, perImageMatches],
  );

  const groups = React.useMemo(() => imageUris.map((uri, imageIndex) => {
    const top = topMatchesForImage(perImageMatches.get(uri) ?? []);
    const confidence: MatchConfidence = classifyMatchConfidence(top);
    const picked = selectedByImage.get(uri);
    const selectedKey = picked && top.some(match => matchKey(match.music) === picked)
      ? picked
      : confidence === 'high' ? matchKey(top[0].music) : null;
    return { uri, imageIndex, top, confidence, selectedKey, recognized: perImageMatches.has(uri) };
  }), [imageUris, perImageMatches, selectedByImage]);

  /** 同一首歌被多张图选中时，只在第一张图上计数，其余标注「与图 X 是同一首」。 */
  const firstImageBySong = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const group of groups) {
      if (group.selectedKey && !map.has(group.selectedKey)) map.set(group.selectedKey, group.imageIndex);
    }
    return map;
  }, [groups]);

  const selectCandidate = useCallback((uri: string, key: string) => {
    setSelectedByImage(previous => new Map(previous).set(uri, key));
    setExpandedImages(previous => {
      const next = new Set(previous);
      next.delete(uri);
      return next;
    });
  }, []);

  const toggleExpanded = useCallback((uri: string) => {
    setExpandedImages(previous => {
      const next = new Set(previous);
      if (next.has(uri)) next.delete(uri);
      else next.add(uri);
      return next;
    });
  }, []);

  const applyImageResult = useCallback((result: ImageTextResult, startedGeneration: number) => {
    const matches = matchSongTitlesForImage(rawData, result.text);
    // v1.20.0：守卫只丢弃识别期间被删除、或会话已清空/关闭的图（旧守卫读闭包里的旧 imageUris，新图结果全被丢弃）。
    setPerImageMatches(previous => applyImageMatches(previous, result.uri, matches, {
      removed: removedUris.current,
      startedGeneration,
      currentGeneration: sessionGeneration.current,
    }));
  }, [rawData]);

  const recognizeUris = useCallback(async (uris: string[]) => {
    const existingUris = new Set(imageTexts.map(item => item.uri));
    const newUris = uris.filter(uri => uri && !existingUris.has(uri)).slice(0, Math.max(0, MAX_IMAGES - imageTexts.length));
    if (newUris.length === 0) {
      if (uris.length > 0) setStatus(`最多保留 ${MAX_IMAGES} 张图片，或图片已经添加过`);
      return;
    }

    setWorking(true);
    const startedGeneration = sessionGeneration.current;
    for (const uri of newUris) removedUris.current.delete(uri);
    // v1.20.0：先显示缩略图，再逐张识别。
    setImageUris(current => appendPendingImages(current, newUris, MAX_IMAGES));
    const nextResults = [...imageTexts];
    const total = imageTexts.length + newUris.length;
    const yieldToUi = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    try {
      for (let index = 0; index < newUris.length; index += 1) {
        const uri = newUris[index];
        if (sessionGeneration.current !== startedGeneration) return;
        if (removedUris.current.has(uri)) continue;
        setStatus(describeOcrProgress('recognizing', imageTexts.length + index + 1, total));
        const recognizedParts: string[] = [];
        for (const script of [TextRecognitionScript.JAPANESE, TextRecognitionScript.CHINESE, TextRecognitionScript.LATIN]) {
          try {
            const ocr = await TextRecognition.recognize(uri, script);
            if (ocr.text.trim()) recognizedParts.push(ocr.text.trim());
          } catch {
            // Optional language models may be unavailable on a device.
          }
        }
        if (sessionGeneration.current !== startedGeneration) return;
        if (removedUris.current.has(uri)) continue;
        const result: ImageTextResult = { uri, text: [...new Set(recognizedParts)].join('\n') };
        nextResults.push(result);
        setStatus(describeOcrProgress('matching', imageTexts.length + index + 1, total));
        await yieldToUi();
        // v1.16.7：逐图即时匹配，完成后该图候选立即可见。
        applyImageResult(result, startedGeneration);
      }
      if (sessionGeneration.current !== startedGeneration) return;
      const kept = nextResults.filter(item => !removedUris.current.has(item.uri));
      setImageTexts(kept);
      setStatus(`已识别 ${kept.length} 张图片`);
    } catch (error: any) {
      setStatus(`识别失败：${error?.message || '未知错误'}`);
    } finally {
      setWorking(false);
    }
  }, [applyImageResult, imageTexts]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void ImagePicker.getPendingResultAsync().then(result => {
      if (!active || !result || !('canceled' in result) || result.canceled || !result.assets) return;
      void recognizeUris(result.assets.map(asset => asset.uri));
    }).catch(() => {
      // No pending result is normal on iOS and after a normal Android return.
    });
    return () => {
      active = false;
    };
  }, [visible, recognizeUris]);

  useEffect(() => {
    if (!visible) {
      if (preserveResultsOnClose.current) {
        preserveResultsOnClose.current = false;
        return;
      }
      sessionGeneration.current += 1;
      removedUris.current = new Set();
      setImageUris([]);
      setImageTexts([]);
      setPerImageMatches(new Map());
      setSelectedByImage(new Map());
      setExpandedImages(new Set());
      setStatus('可连续拍摄，或从相册选择多张图片');
      setPlanFeedback(null);
      setWorking(false);
      setOcrExpanded(false);
    }
  }, [visible]);

  const captureAndRecognize = async () => {
    if (working || imageUris.length >= MAX_IMAGES) return;
    setStatus('正在请求相机权限…');
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setStatus('没有相机权限，无法拍摄曲名');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: 'images',
        allowsEditing: false,
        quality: 0.9,
        cameraType: CameraType.back,
      });
      if (result.canceled || !result.assets?.[0]?.uri) {
        setStatus(imageUris.length > 0 ? '已取消拍摄，可继续添加图片' : '已取消拍摄');
        return;
      }
      await recognizeUris([result.assets[0].uri]);
    } catch (error: any) {
      setStatus(`拍摄失败：${error?.message || '未知错误'}`);
    }
  };

  const pickMultipleImages = async () => {
    if (working || imageUris.length >= MAX_IMAGES) return;
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setStatus('没有相册权限，无法导入图片');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: 'images',
        allowsEditing: false,
        allowsMultipleSelection: true,
        selectionLimit: MAX_IMAGES - imageUris.length,
        quality: 0.9,
      });
      if (result.canceled || !result.assets) {
        setStatus(imageUris.length > 0 ? '已取消导入，可继续添加图片' : '已取消导入');
        return;
      }
      await recognizeUris(result.assets.map(asset => asset.uri));
    } catch (error: any) {
      setStatus(`导入失败：${error?.message || '未知错误'}`);
    }
  };

  /** v1.16.7：删图 = 删该图候选 + 重新合并（无全量重扫，卡顿根因移除）。 */
  const removeImage = (uri: string) => {
    removedUris.current.add(uri);
    setImageUris(previous => previous.filter(item => item !== uri));
    setImageTexts(previous => previous.filter(item => item.uri !== uri));
    setPerImageMatches(previous => {
      const next = new Map(previous);
      next.delete(uri);
      return next;
    });
    setSelectedByImage(previous => {
      const next = new Map(previous);
      next.delete(uri);
      return next;
    });
  };

  const clearImages = () => {
    sessionGeneration.current += 1;
    removedUris.current = new Set();
    setImageUris([]);
    setImageTexts([]);
    setPerImageMatches(new Map());
    setSelectedByImage(new Map());
    setExpandedImages(new Set());
    setStatus('可连续拍摄，或从相册选择多张图片');
    setPlanFeedback(null);
    setOcrExpanded(false);
  };

  const handleOpenSong = (music: MusicData) => {
    preserveResultsOnClose.current = true;
    onOpenSong(music);
  };

  const handleQuickAdd = (music: MusicData) => {
    if (!planLoaded) {
      setPlanFeedback('推分计划正在加载，请稍后再试');
      return;
    }
    const difficultyIndex = getQuickAddDifficulty(music);
    if (difficultyIndex === null) {
      setPlanFeedback(`「${music.title}」没有可加入的谱面`);
      return;
    }
    const difficultyLabel = DifficultyLabels[difficultyIndex];
    if (isInPlan(music.id, difficultyIndex, music.type)) {
      setPlanFeedback(`已在推分计划：${music.title} · ${difficultyLabel}`);
      return;
    }
    addEntry({ songId: music.id, musicType: music.type, difficultyIndex });
    setPlanFeedback(`已加入推分计划：${music.title} · ${difficultyLabel}`);
  };

  /** v1.19.0：某张图当前选中的那首（可「重选」展开候选）。 */
  const renderSelectedRow = (match: TitleMatch, uri: string, duplicateOf: number | undefined, expanded: boolean) => {
    const difficultyIndex = getQuickAddDifficulty(match.music);
    const difficultyLabel = difficultyIndex === null ? null : DifficultyLabels[difficultyIndex];
    const alreadyInPlan = difficultyIndex !== null && planLoaded && isInPlan(match.music.id, difficultyIndex, match.music.type);
    return (
      <View style={styles.resultRow}>
        <Pressable style={styles.resultMain} onPress={() => handleOpenSong(match.music)} accessibilityRole="button" accessibilityLabel={`查看歌曲 ${match.music.title}`}>
          <View style={styles.resultInfo}>
            <Text style={styles.resultTitle} numberOfLines={2}>
              <Text style={styles.resultRank}>✓ </Text>{match.music.title}
            </Text>
            <Text style={styles.resultMeta}>{match.music.basic_info.artist} · {match.music.type}</Text>
            <Text style={styles.resultSource}>为什么是这首：{describeMatchReason(match)}</Text>
            {hasMatchedAlias(match) && <Text style={styles.resultVia}>经别名匹配：{match.matchedText}</Text>}
            {duplicateOf !== undefined && <Text style={styles.resultVia}>与图 {duplicateOf + 1} 是同一首（已去重）</Text>}
          </View>
        </Pressable>
        <View style={styles.resultActions}>
          <Pressable onPress={() => toggleExpanded(uri)} hitSlop={6}>
            <Text style={styles.reselectText}>{expanded ? '收起 ▲' : '重选 ▾'}</Text>
          </Pressable>
          {duplicateOf === undefined && (
            <Pressable style={[styles.quickAddButton, (!planLoaded || difficultyIndex === null) && styles.quickAddButtonDisabled]} onPress={() => handleQuickAdd(match.music)} disabled={!planLoaded || difficultyIndex === null}>
              <Text style={styles.quickAddText}>{!planLoaded ? '计划加载中' : alreadyInPlan ? '已在计划' : difficultyLabel ? `+ ${difficultyLabel}` : '不可加入'}</Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  };

  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>拍照识别曲名</Text>
              <Text style={styles.subtitle}>支持连续拍摄和相册多选；只识别照片文字，不识别曲绘</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}><Text style={styles.close}>关闭</Text></Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            {imageUris.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbnailRow}>
                {imageUris.map((uri, index) => (
                  <View key={uri} style={styles.thumbnailWrap}>
                    <Image source={{ uri }} style={styles.thumbnail} />
                    <Pressable
                      style={styles.removeImage}
                      onPress={() => removeImage(uri)}
                      onStartShouldSetResponder={() => true}
                      onTouchEnd={event => event.stopPropagation()}
                      accessibilityLabel="删除这张图片"
                    >
                      <Text style={styles.removeImageText}>×</Text>
                    </Pressable>
                    <Text style={styles.thumbnailIndex}>{index + 1}</Text>
                  </View>
                ))}
              </ScrollView>
            )}
            <Text style={styles.status}>{working ? '⏳ ' : ''}{status}</Text>
            <View style={styles.captureRow}>
              <Pressable style={[styles.captureButton, styles.captureHalf, working && styles.disabled]} onPress={() => void captureAndRecognize()} disabled={working || imageUris.length >= MAX_IMAGES}>
                <Text style={styles.captureText}>{imageUris.length > 0 ? '继续拍摄' : '打开相机'}</Text>
              </Pressable>
              <Pressable style={[styles.galleryButton, styles.captureHalf, working && styles.disabled]} onPress={() => void pickMultipleImages()} disabled={working || imageUris.length >= MAX_IMAGES}>
                <Text style={styles.galleryText}>相册多选</Text>
              </Pressable>
            </View>
            {imageUris.length > 0 && <Pressable style={styles.clearButton} onPress={clearImages} disabled={working}><Text style={styles.clearText}>清空图片并重新识别</Text></Pressable>}

            {groups.some(group => group.recognized) && (
              <View style={styles.results}>
                <Text style={styles.sectionTitle}>
                  识别结果（每张图前 {5} 名候选，合并去重后共 {mergedMatches.length} 首候选，已选 {firstImageBySong.size} 首）
                </Text>
                {groups.filter(group => group.recognized).map(group => {
                  const expanded = expandedImages.has(group.uri) || !group.selectedKey;
                  const selected = group.top.find(match => matchKey(match.music) === group.selectedKey) ?? null;
                  const duplicateOf = group.selectedKey !== null ? firstImageBySong.get(group.selectedKey) : undefined;
                  const isDuplicate = duplicateOf !== undefined && duplicateOf !== group.imageIndex;
                  return (
                    <View key={group.uri} style={styles.group}>
                      <View style={styles.groupHeader}>
                        <Text style={styles.groupTitle}>图 {group.imageIndex + 1}</Text>
                        <Text style={[styles.confidenceTag, group.confidence === 'high' ? styles.confidenceHigh : styles.confidenceLow]}>
                          {group.confidence === 'high' ? '高置信度' : group.confidence === 'low' ? '识别不确定' : '未识别到曲名'}
                        </Text>
                      </View>
                      {group.confidence === 'none' && <Text style={styles.groupHint}>这张图没有匹配到曲名，可以换个角度重拍。</Text>}
                      {group.confidence === 'low' && !selected && (
                        <Text style={styles.groupHint}>请从下面 {group.top.length} 个候选里点选正确的一首。</Text>
                      )}
                      {selected && renderSelectedRow(selected, group.uri, isDuplicate ? duplicateOf : undefined, expanded)}
                      {expanded && group.top.length > 0 && (
                        <View style={styles.candidateList}>
                          {group.top.map((match, rank) => {
                            const key = matchKey(match.music);
                            const isSelected = key === group.selectedKey;
                            return (
                              <Pressable
                                key={key}
                                style={[styles.candidateRow, isSelected && styles.candidateRowSelected]}
                                onPress={() => selectCandidate(group.uri, key)}
                                accessibilityRole="button"
                                accessibilityLabel={`选择 ${match.music.title}`}
                              >
                                <View style={styles.resultInfo}>
                                  <Text style={styles.resultTitle} numberOfLines={2}>
                                    <Text style={styles.resultRank}>{isSelected ? '✓ ' : `${rank + 1}. `}</Text>{match.music.title}
                                  </Text>
                                  <Text style={styles.resultMeta}>{match.music.basic_info.artist} · {match.music.type}</Text>
                                  <Text style={styles.resultSource}>{describeMatchReason(match)}</Text>
                                </View>
                                <Text style={styles.score}>{Math.round(match.score * 100)}%</Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}

            {imageTexts.length > 0 && (
              <View style={styles.ocrBox}>
                <Pressable style={styles.ocrToggle} onPress={() => setOcrExpanded(value => !value)}>
                  <Text style={styles.ocrToggleText}>{ocrExpanded ? '收起识别文字 ▲' : `查看识别文字（${imageTexts.length} 张） ▼`}</Text>
                </Pressable>
                {ocrExpanded && imageTexts.map((item, index) => (
                  <Text key={item.uri} style={styles.ocrText}>#{index + 1} {item.text || '（没有识别到文字）'}</Text>
                ))}
              </View>
            )}
            {planFeedback && <Text style={styles.planFeedback}>{planFeedback}</Text>}
            <Text style={styles.note}>提示：请尽量让曲名完整、清晰地出现在照片中。多张图片会逐张识别并按歌曲谱面去重。</Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.64)' },
  card: { maxHeight: '92%', backgroundColor: Colors.bg.primary, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingHorizontal: 20, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: Colors.border.light },
  title: { fontSize: 18, fontWeight: '800', color: Colors.text.primary },
  subtitle: { marginTop: 4, maxWidth: 270, fontSize: 10, color: Colors.text.muted },
  close: { fontSize: 12, fontWeight: '700', color: Colors.accent.primary },
  body: { padding: 20, paddingBottom: 42, gap: 12 },
  thumbnailRow: { gap: 8 },
  thumbnailWrap: { width: 76, height: 76, borderRadius: 10, overflow: 'visible' },
  thumbnail: { width: 76, height: 76, borderRadius: 10, backgroundColor: Colors.bg.secondary },
  removeImage: { position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.functional.danger },
  removeImageText: { color: '#fff', fontSize: 16, lineHeight: 18, fontWeight: '800' },
  thumbnailIndex: { position: 'absolute', bottom: 3, left: 5, color: '#fff', fontSize: 10, fontWeight: '800' },
  status: { fontSize: 12, lineHeight: 18, color: Colors.text.secondary },
  captureRow: { flexDirection: 'row', gap: 8 },
  captureHalf: { flex: 1 },
  captureButton: { alignItems: 'center', paddingVertical: 13, borderRadius: 12, backgroundColor: Colors.accent.primary },
  captureText: { fontSize: 13, fontWeight: '800', color: '#fff' },
  galleryButton: { alignItems: 'center', justifyContent: 'center', paddingVertical: 13, borderRadius: 12, backgroundColor: `${Colors.accent.secondary}22`, borderWidth: 1, borderColor: Colors.accent.secondary },
  galleryText: { fontSize: 13, fontWeight: '800', color: Colors.accent.secondary },
  disabled: { opacity: 0.5 },
  clearButton: { alignItems: 'center', paddingVertical: 7 },
  clearText: { fontSize: 11, color: Colors.functional.danger },
  ocrBox: { padding: 12, borderRadius: 10, backgroundColor: Colors.bg.secondary, gap: 6 },
  sectionTitle: { fontSize: 12, fontWeight: '800', color: Colors.text.primary },
  ocrToggle: { paddingVertical: 4 },
  ocrToggleText: { fontSize: 12, fontWeight: '800', color: Colors.accent.secondary },
  ocrText: { fontSize: 11, lineHeight: 17, color: Colors.text.secondary },
  results: { gap: 8 },
  resultRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8, padding: 11, borderRadius: 10, backgroundColor: Colors.bg.tertiary, borderWidth: 1, borderColor: Colors.border.light },
  resultMain: { flex: 1, justifyContent: 'center' },
  resultInfo: { gap: 3 },
  resultTitle: { fontSize: 13, fontWeight: '800', color: Colors.text.primary },
  resultMeta: { fontSize: 10, color: Colors.text.secondary },
  resultSource: { fontSize: 9, color: Colors.text.muted },
  resultRank: { color: Colors.accent.primary },
  resultVia: { fontSize: 9, fontWeight: '700', color: Colors.accent.secondary },
  resultActions: { alignItems: 'flex-end', justifyContent: 'space-between', gap: 6 },
  score: { fontSize: 12, fontWeight: '800', color: Colors.accent.primary },
  quickAddButton: { paddingHorizontal: 7, paddingVertical: 5, borderRadius: 7, backgroundColor: `${Colors.accent.secondary}22`, borderWidth: 1, borderColor: Colors.accent.secondary },
  quickAddButtonDisabled: { opacity: 0.5 },
  quickAddText: { fontSize: 9, fontWeight: '800', color: Colors.accent.secondary },
  group: { gap: 6, padding: 10, borderRadius: 12, backgroundColor: Colors.bg.secondary },
  groupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  groupTitle: { fontSize: 12, fontWeight: '800', color: Colors.text.primary },
  confidenceTag: { fontSize: 9, fontWeight: '800', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
  confidenceHigh: { color: Colors.functional.success, backgroundColor: `${Colors.functional.success}22` },
  confidenceLow: { color: Colors.functional.warning, backgroundColor: `${Colors.functional.warning}22` },
  groupHint: { fontSize: 11, color: Colors.functional.warning },
  candidateList: { gap: 6 },
  candidateRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 9, borderRadius: 9, borderWidth: 1, borderColor: Colors.border.light, backgroundColor: Colors.bg.tertiary },
  candidateRowSelected: { borderColor: Colors.accent.primary, backgroundColor: `${Colors.accent.primary}14` },
  reselectText: { fontSize: 10, fontWeight: '800', color: Colors.accent.secondary },
  planFeedback: { fontSize: 11, lineHeight: 16, color: Colors.accent.secondary },
  note: { fontSize: 10, lineHeight: 15, color: Colors.text.muted },
});

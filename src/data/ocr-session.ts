/**
 * v1.20.0：拍照识别会话的纯逻辑（从 TitleRecognizer 抽出，便于回归）。
 *
 * 旧实现（v1.16.8–v1.19.0）的竞态守卫是 `if (!imageUris.includes(uri)) return previous`，
 * 读的是 useCallback 闭包里的旧 imageUris；而新图是在匹配之后才加入 imageUris 的，
 * 于是每张新图的结果都被当成「已删除」丢弃，结果区永远为空（用户反馈：识别很久后什么都不显示）。
 * 现在只丢弃「识别期间被用户删除」或「会话已清空/关闭」的图。
 */

export interface OcrSessionGuard {
  /** 识别期间被删除的图片 uri。 */
  removed: ReadonlySet<string>;
  /** 发起识别时的会话代号；清空或关闭弹窗会让代号 +1。 */
  startedGeneration: number;
  currentGeneration: number;
}

export function shouldApplyImageResult(uri: string, guard: OcrSessionGuard): boolean {
  return guard.startedGeneration === guard.currentGeneration && !guard.removed.has(uri);
}

/** 把一张图的匹配结果写入逐图结果表；被删除或过期会话的结果原样丢弃（返回同一个对象）。 */
export function applyImageMatches<T>(
  previous: Map<string, T>,
  uri: string,
  matches: T,
  guard: OcrSessionGuard,
): Map<string, T> {
  if (!shouldApplyImageResult(uri, guard)) return previous;
  const next = new Map(previous);
  next.set(uri, matches);
  return next;
}

/** 新图在开始识别前就加入缩略图列表（保持顺序、不重复、不超过上限）。 */
export function appendPendingImages(current: string[], uris: string[], max: number): string[] {
  const next = [...current];
  for (const uri of uris) {
    if (next.length >= max) break;
    if (uri && !next.includes(uri)) next.push(uri);
  }
  return next;
}

export type OcrStage = 'recognizing' | 'matching';

export function describeOcrProgress(stage: OcrStage, index: number, total: number): string {
  const verb = stage === 'recognizing' ? '正在识别文字' : '正在匹配曲名';
  return `${verb}：第 ${index} / ${total} 张图片…`;
}

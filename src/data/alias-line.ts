/**
 * v1.20.0：歌曲详情页别名默认只显示一行。按实际测得的 chip 宽度计算第一行能放几个，
 * 行尾留出「展开 · 共 N 个」按钮的位置。纯函数，node 回归可直接运行。
 */

/**
 * @param widths 每个别名 chip 的宽度（按显示顺序）
 * @param containerWidth 别名区宽度
 * @param gap chip 之间的间距
 * @param moreWidth 「展开」按钮宽度
 * @returns 折叠时显示的别名个数；等于 widths.length 表示一行放得下，不需要「展开」按钮
 */
export function fitAliasFirstLine(widths: number[], containerWidth: number, gap: number, moreWidth: number): number {
  if (widths.length === 0 || containerWidth <= 0) return widths.length;
  let used = 0;
  for (let index = 0; index < widths.length; index += 1) {
    used += (index > 0 ? gap : 0) + widths[index];
    if (used > containerWidth + 0.5) break;
    if (index === widths.length - 1) return widths.length;
  }
  // 放不下全部：留出「展开」按钮，至少显示 1 个。
  let count = 0;
  used = moreWidth;
  for (let index = 0; index < widths.length; index += 1) {
    const next = used + gap + widths[index];
    if (next > containerWidth + 0.5) break;
    used = next;
    count += 1;
  }
  return Math.max(1, count);
}

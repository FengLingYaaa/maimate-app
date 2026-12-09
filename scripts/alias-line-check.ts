/**
 * v1.20.0 回归：歌曲详情页别名默认只显示一行（fitAliasFirstLine）。
 */
import { fitAliasFirstLine } from '../src/data/alias-line';

let failures = 0;
function expect(condition: boolean, label: string, detail = ''): void {
  if (condition) console.log(`PASS ${label}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

// 宽 300，间距 6，「展开」按钮 90。
expect(fitAliasFirstLine([60, 60, 60], 300, 6, 90) === 3, '一行放得下 → 全部显示，不出「展开」');
expect(fitAliasFirstLine([60, 60, 60, 60, 60], 300, 6, 90) === 3, '放不下 → 留出「展开」位置', '90+6+60×3+6×2=288 ≤ 300，再加一个超出');
expect(fitAliasFirstLine([280, 40, 40], 300, 6, 90) === 1, '第一个很长也至少显示 1 个');
expect(fitAliasFirstLine([], 300, 6, 90) === 0, '没有别名');
expect(fitAliasFirstLine([100, 100, 88], 300, 6, 90) === 3, '恰好一行（100+6+100+6+88=300）');
expect(fitAliasFirstLine([50, 50], 0, 6, 90) === 2, '宽度未测得时不截断（由页面用临时个数兜底）');

if (failures > 0) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('\nalias-line-check: all passed');

/**
 * v1.20.0：快照与 B50 历史仓库的 expo-file-system 实现（App 内使用）。
 * 目录：documentDirectory/score-snapshots/ 与 documentDirectory/b50-history/
 * （应用私有存储，卸载即删除，不受 AsyncStorage 6 MB 上限约束）。
 */
import * as FileSystem from 'expo-file-system/legacy';
import { SnapshotRepository, type FsAdapter } from './snapshot-repository';
import { B50HistoryRepository } from './b50-history';

export const SNAPSHOT_DIRECTORY_NAME = 'score-snapshots/';
export const B50_HISTORY_DIRECTORY_NAME = 'b50-history/';

const ensured = new Map<string, Promise<void>>();

function rootOf(directoryName: string): string {
  const base = FileSystem.documentDirectory;
  if (!base) throw new Error('无法访问应用文档目录');
  return `${base}${directoryName}`;
}

async function ensureDirectory(root: string): Promise<void> {
  let pending = ensured.get(root);
  if (!pending) {
    pending = (async () => {
      const info = await FileSystem.getInfoAsync(root);
      if (!info.exists) await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    })();
    pending.catch(() => ensured.delete(root));
    ensured.set(root, pending);
  }
  await pending;
}

function createExpoFsAdapter(root: string): FsAdapter {
  return {
    async read(path) {
      await ensureDirectory(root);
      const info = await FileSystem.getInfoAsync(path);
      if (!info.exists) return null;
      return FileSystem.readAsStringAsync(path, { encoding: FileSystem.EncodingType.UTF8 });
    },
    async write(path, content) {
      await ensureDirectory(root);
      await FileSystem.writeAsStringAsync(path, content, { encoding: FileSystem.EncodingType.UTF8 });
    },
    async remove(path) {
      await FileSystem.deleteAsync(path, { idempotent: true });
    },
  };
}

let snapshotRepository: SnapshotRepository | null = null;
let b50HistoryRepository: B50HistoryRepository | null = null;

export function getSnapshotRepository(): SnapshotRepository {
  if (!snapshotRepository) {
    const root = rootOf(SNAPSHOT_DIRECTORY_NAME);
    snapshotRepository = new SnapshotRepository(createExpoFsAdapter(root), root);
  }
  return snapshotRepository;
}

export function getB50HistoryRepository(): B50HistoryRepository {
  if (!b50HistoryRepository) {
    const root = rootOf(B50_HISTORY_DIRECTORY_NAME);
    b50HistoryRepository = new B50HistoryRepository(createExpoFsAdapter(root), root);
  }
  return b50HistoryRepository;
}

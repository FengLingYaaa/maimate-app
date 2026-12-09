/**
 * v1.20.0：快照仓库的 expo-file-system 实现（App 内使用）。
 * 目录：documentDirectory/score-snapshots/（应用私有存储，卸载即删除，不受 AsyncStorage 6 MB 上限约束）。
 */
import * as FileSystem from 'expo-file-system/legacy';
import { SnapshotRepository, type FsAdapter } from './snapshot-repository';

export const SNAPSHOT_DIRECTORY_NAME = 'score-snapshots/';

let ensured: Promise<void> | null = null;

function snapshotRoot(): string {
  const base = FileSystem.documentDirectory;
  if (!base) throw new Error('无法访问应用文档目录');
  return `${base}${SNAPSHOT_DIRECTORY_NAME}`;
}

async function ensureDirectory(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const root = snapshotRoot();
      const info = await FileSystem.getInfoAsync(root);
      if (!info.exists) await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    })().catch(error => {
      ensured = null;
      throw error;
    });
  }
  await ensured;
}

export const expoFsAdapter: FsAdapter = {
  async read(path) {
    await ensureDirectory();
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return null;
    return FileSystem.readAsStringAsync(path, { encoding: FileSystem.EncodingType.UTF8 });
  },
  async write(path, content) {
    await ensureDirectory();
    await FileSystem.writeAsStringAsync(path, content, { encoding: FileSystem.EncodingType.UTF8 });
  },
  async remove(path) {
    await FileSystem.deleteAsync(path, { idempotent: true });
  },
};

let repository: SnapshotRepository | null = null;

export function getSnapshotRepository(): SnapshotRepository {
  if (!repository) repository = new SnapshotRepository(expoFsAdapter, snapshotRoot());
  return repository;
}

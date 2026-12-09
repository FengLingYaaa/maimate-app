# MaiMate — 舞萌伴侣

> Read the exact versioned Expo docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

## Quick Start

```bash
# 在仓库根目录
npm ci --legacy-peer-deps
npx expo start
```

## Architecture

- **Expo SDK 57** with Expo Router (file-based routing)
- **State**: Zustand stores in `src/store/`
- **Routes**: `app/(tabs)/` (曲库 index / random / plan / fortune / explore / plates / settings/*) plus stack pages `app/b50.tsx`, `rating-history.tsx`, `rating-target.tsx`, `snapshots.tsx`, `song/[id].tsx`
- **Data**: Diving-Fish Prober API → `src/api/prober.ts` → `src/data/music-list.ts` (10-dimension filter engine + alias search); aliases from Yuzu via `src/api/aliases.ts`; cover fallback chain to LXNS in `src/data/cover-chain.ts`
- **Pure logic** lives in `src/data/` and is covered by `scripts/*-check.ts` (`npm run test:*`); run `npm run lint` and all `test:*` before committing
- **UI**: Custom components in `src/components/`, styled with `StyleSheet.create`
- **Theme**: Deep dark (#0f0f1a) with neon pink/purple/cyan accents — "霓虹舞伴"

## Prober API

- Public: `GET https://www.diving-fish.com/api/maimaidxprober/music_data`
- No auth for music data; cache aggressively
- License: MIT — include attribution

## Docs

- Full design: `docs/DESIGN.md` (read first; append a change entry per §10 after every step)
- Build & release: `docs/BUILD.md`
- Colors: `src/constants/colors.ts`
- Game constants: `src/constants/game.ts`

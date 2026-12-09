# MaiMate 构建指南

> 目标是生成可直接安装的独立 `app-release.apk`，**不使用 Expo Go、不需要扫码**。Expo Go 仅是可选的开发预览工具，不适用于本项目当前手机环境。

## 方式一：GitHub Actions 云构建（推荐，无需本地 Android 环境）

在任何一台能上网的电脑上都可以，完全不需要安装 Android SDK：

1. 打开仓库页面 https://github.com/FengLingYaaa/maimate-app
2. 点击 **Actions** 标签页
3. 左侧选择 **Build Android APK**
4. 点击右侧 **Run workflow** → **Run workflow**（绿色按钮）
5. 等待约 10~15 分钟，任务完成后进入该次运行页面
6. 在 **Artifacts** 区域下载 `MaiMate-APK`

> Artifact 内容与触发方式有关：tag（`v*`）构建的 Artifact 在原始 `app-release.apk` 之外，还包含命名副本 `MaiMate-v<版本>.apk`（如 `MaiMate-v1.17.3.apk`）和 `MaiMate-latest.apk`；手动触发（Run workflow）的 Artifact 仅含原始 `app-release.apk`。

> GitHub 托管 runner 内存充足，不受本机 4GB 容器限制。

### 官网重构静态素材检查与部署

GitHub 源码中的网站静态文件位于 `.landing-deploy/`：`index.html` 首页、`changelog.html` 更新日志、`icon.png` 应用图标和 `_worker.js`。`_worker.js` 负责将 `/MaiMate-latest.apk` 重定向到 GitHub Release，并把 `/changelog.html` 映射到 Pages 规范化后的 `/changelog` 静态资源；这不会自动部署 Pages 静态文件。

每次更新网站内容后，必须把整个 `.landing-deploy/` 目录（包括新页面、新图片和 `_worker.js`）发布到 Cloudflare Pages 项目 `maimate-landing`：

```bash
npx wrangler pages deploy .landing-deploy --project-name maimate-landing --branch main --commit-hash <git-sha> --commit-message "MaiMate landing update"
```

部署后验证 `/`、`/changelog.html`、`/icon.png` 均为新内容，且 `/MaiMate-latest.apk` 返回正确的 GitHub latest 跳转。只有站点目标账号认证可用时才可以执行生产部署。v1.17.3 的正式站已通过 Production 部署上线。

#### 自动部署（`.github/workflows/deploy-landing.yml`）

自 2026-12-09 起官网可由 GitHub Actions 自动部署，上面的手动命令保留作备用。

- 触发：`Build Android APK` 由 `v*` tag 触发且成功之后；`main` 上 `.landing-deploy/` 有改动时；或在 Actions 页面手动运行 `Deploy landing site`。
- 安全闸：`package.json` 版本对应的 Release `v<版本>` 不存在时跳过并提示，避免官网先显示新版本、下载按钮却还是旧 APK。发版时先推送版本号提交（此时跳过），tag 构建成功后会自动部署。
- 部署内容：先跑 `scripts/landing-worker-check.mjs`，再复制 `.landing-deploy/`，把首页页脚 `<span data-deploy-info>手动部署</span>` 替换为「v版本 · 短提交 · 北京时间」，然后 `wrangler pages deploy … --project-name maimate-landing --branch main`。手动部署时页脚显示「手动部署」。
- 线上验收：3 分钟内轮询首页，要求出现「下载 MaiMate v版本」和本次短提交；再检查 `/changelog.html` 含当前版本、`/icon.png` 可访问、`/MaiMate-latest.apk` 302 跳转到 GitHub latest。任一失败则工作流失败。
- 需要的仓库 Secrets：`CLOUDFLARE_API_TOKEN`（自定义令牌，权限仅「帐户 · Cloudflare Pages · 编辑」）和 `CLOUDFLARE_ACCOUNT_ID`。已于 2026-12-09 配置。

tag 构建同时会把 APK 大小与 SHA-256 写进 Release 说明顶部（`<!-- maimate-apk-info -->` 段，重复运行时替换），CI 的回归步骤改为自动运行 `package.json` 中全部 `test:*`。

### 发布到个人下载站

发布版本时，推荐用带 `v` 前缀的 tag 触发同一工作流：

```bash
git tag -a v1.3.0-alpha -m "MaiMate v1.3.0-alpha"
git push origin v1.3.0-alpha
```

工作流会完成 arm64 APK 云构建，并把产物以两个文件名同时上传到该 tag 对应的 GitHub Release：

- `MaiMate-v<版本>.apk`（如 `MaiMate-v1.17.3.apk`）：按 tag 留存的版本化命名
- `MaiMate-latest.apk`：沿用原有固定下载名，现有 latest 直链继续可用

随后更新 `landing/_worker.js` 中的 Release 地址，执行 `landing/deploy-download-site.sh` 部署 Cloudflare Pages/Worker；下载站不会把 42 MiB APK 直接上传到 Pages，而是由 Worker 转发 GitHub Release 资产。

> 命名发生在云构建的发布阶段：无论本地还是 GitHub Actions，Gradle 的原始产物始终是 `app-release.apk`；`MaiMate-v<版本>.apk` / `MaiMate-latest.apk` 由 workflow 在上传 Release 与 Artifact 前复制改名生成。

## 方式二：本地构建（需要 Android 环境）

### 前置条件

- Node.js 20+
- JDK 17
- Android SDK（platforms;android-36, build-tools;36.0.0, NDK 27.1.12297006, CMake 3.30.5）
- 内存 ≥ 8GB（本机 4GB 容器会 OOM，见下方调优）

### 步骤

```bash
git clone https://github.com/FengLingYaaa/maimate-app.git
cd maimate-app
npm install --legacy-peer-deps
npx expo prebuild --platform android --no-install
cd android
./gradlew assembleRelease
# 产物: android/app/build/outputs/apk/release/app-release.apk
```

> 本地 Gradle 原始产物保持 `app-release.apk` 不变；`MaiMate-v<版本>.apk` / `MaiMate-latest.apk` 等版本化命名由 GitHub workflow 在 Release/Artifact 发布阶段完成（见方式一）。

### 低内存容器（4GB）调优

`android/gradle.properties` 已包含低内存配置（768m 堆、串行构建、仅 arm64）。
如果仍触发内核 OOM（`Gradle build daemon disappeared unexpectedly`）：

```bash
# 构建前释放内存
pkill -f KotlinCompileDaemon   # 清理残留编译守护进程
pkill -f GradleDaemon

# 检查容器内存余量（需要 > 2GB 空闲）
cat /sys/fs/cgroup/memory.current
cat /sys/fs/cgroup/memory.max

# 分步构建降低内存峰值
./gradlew :app:createBundleReleaseJsAndAssets   # 先出 JS bundle
./gradlew assembleRelease                        # 再打包 APK
```

### APK 产物信息

- 路径: `android/app/build/outputs/apk/release/app-release.apk`
- 包名: `cc.flya.maimate`
- 架构: arm64-v8a（覆盖几乎所有现代手机）
- 签名: debug keystore（内测用；正式发布前需替换自己的 keystore）

### 重要：依赖版本必须与 Expo SDK 57 对齐

`package.json` 中的原生库版本已按 `expo/bundledNativeModules.json` 对齐。
**不要**使用 create-expo-app 旧模板的过时版本，否则 JS 打包会报：

```
Unable to resolve module react-native/Libraries/Renderer/shims/ReactNative
from react-native-reanimated/src/platform-specific/findHostInstance.ts
```

正确组合（Expo SDK 57 / RN 0.86）：
- `react-native-reanimated`: **4.5.1**（不是 3.18！）
- `react-native-worklets`: 0.10.1（reanimated v4 必需）
- `react-native-gesture-handler`: ~2.32.0
- `react-native-screens`: ~4.26.0
- `react-native-safe-area-context`: ~5.7.0
- `@react-native-async-storage/async-storage`: 2.2.0

### 本机（DSH 工作区）4GB 容器限制说明

本工作区所在的 Linux 容器给用户进程分配约 4GB cgroup 内存（含 DSH 及其他会话进程），
RN 新架构的原生 C++ 编译峰值会超过该限额，导致内核 OOM：

```
Gradle build daemon disappeared unexpectedly (it may have been killed or may have crashed)
```

`cat /sys/fs/cgroup/memory.max` 可查限额（4294967296 ≈ 4GB）。这是环境硬限制，
**本机构建会失败，请使用方式一（GitHub Actions）或在内存 ≥8GB 的其他电脑上构建**。

## 方式三：开发调试（Expo Go）

仅用于开发阶段快速预览（最终安装仍需 APK）：

```bash
npm install
npx expo start
# 手机安装 Expo Go 后扫码
```
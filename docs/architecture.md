# carvo-web アーキテクチャ & 運用設計書

Carvo（スノーボード・サーフスケート滑走フォームロガー）の公式公開 Web リポジトリ `eno314/carvo-web` の現行構成・制約・ビルド検証・デプロイ手順を定義します。

- 開発者・エージェント向け規約: [AGENTS.md](../AGENTS.md)
- 品質・レビュー制約（憲章）: [docs/factory/CHARTER.md](factory/CHARTER.md)

---

## 1. 全体構成（2層アーキテクチャ）

GitHub Pages（`https://eno314.github.io/carvo-web/`）上で、用途と制約の異なる 2 つの層を統合して配信します。

```text
site/     (静的 HTML + CSS / JS ゼロ)        ┐
                                              ├─▶ scripts/assemble-dist.mjs ─▶ dist/ ─▶ GitHub Pages
viewer/   (Vite + TypeScript + Three.js)     ┘     (統合 + 5種自動検証)
```

- **`site/`（静的層）:** Google Play 審査クローラや JavaScript 無効環境での確実な読み取りを保証するため、JavaScript を一切含めません。
- **`viewer/`（対話層）:** 3D ゴースト比較ビューア（[`carvo-web#3`](https://github.com/eno314/carvo-web/issues/3)）として隔離し、ビルド成果物を `dist/viewer/` 配下に配置します。すべてのデータ処理はブラウザメモリ内で完結させ、外部サーバーへの送信を行いません。

---

## 2. 静的公式サイト・法務ドキュメント（`site/`）

### 2.1 日英ページ構成（対称 8 ページ）

| 日本語パス | 英語パス | タイトル / 役割 | 保護区分 |
| :--- | :--- | :--- | :--- |
| `site/index.html` | `site/en/index.html` | トップページ（製品概要・スクリーンショット・導線） | 通常 |
| `site/privacy/index.html` | `site/en/privacy/index.html` | プライバシーポリシー（Health Connect Limited Use 準拠） | `LOAD_BEARING` |
| `site/terms/index.html` | `site/en/terms/index.html` | 利用規約・免責事項 | `LOAD_BEARING` |
| `site/support/index.html` | `site/en/support/index.html` | サポート・よくある質問（クローズドテスト案内含む） | 通常 |

### 2.2 共通アセット（`site/assets/`）

| パス | 用途 |
| :--- | :--- |
| `site/assets/styles.css` | 静的サイト共通スタイルシート |
| `site/assets/favicon-32.png` / `app-icon-192.png` / `apple-touch-icon.png` | ファビコン・アプリアイコン |
| `site/assets/og-image.png` | OGP / SNS シェア画像 |
| `site/assets/screenshots/01-record-standby.webp` 〜 `05-quick-review.webp` | ストア・サイト掲載スクリーンショット（5 枚） |

### 2.3 不変条件

- `site/` 配下の全 HTML で `<script>` タグは **0 件**（ゼロ JS 維持）。
- `site/` 配下に未解決の `data-placeholder=` 属性を残さない。
- 日英（`site/` と `site/en/`）でページ構成・主要案内を対称に保つ。
- `privacy/` および `terms/`（日英）は `LOAD_BEARING` 対象であり、変更時は `deep` ゲートと人間精読を必須とする。

### 2.4 公開前運用チェックリスト（プレースホルダー・ストア URL）

公開前に以下の `data-placeholder` 箇所の差し替え状況を確認・管理します（`README.md` から移設）。

- [x] `DEVELOPER_NAME` — 確定した開発者名（`eno314 / Muramu`、Play Console の表示名と一致させる）
- [x] `CONTACT_EMAIL` — 公開問い合わせ用メールアドレス（`eno314.muramu.dev@gmail.com`）
- [x] `EFFECTIVE_DATE` — 制定日 / 最終改定日（`2026年12月27日` / `2026-12-27`）
- [ ] `PLAY_STORE_URL` — 現在は「Google Play 公開準備中」表示（プレースホルダー解除済み）。一般公開後にストア URL のリンクへ差し替え
- [x] `FEEDBACK_FORM_URL` — クローズドテスト・フィードバック窓口（公開連絡先メールへの `mailto:` リンクを案内）

残っているプレースホルダーは以下のコマンドで確認できます：

```bash
grep -rn 'data-placeholder=' site/
```

---

## 3. 3D ゴースト比較ビューア（`viewer/`）

### 3.1 技術スタック・設定

| 項目 | 現行構成 |
| :--- | :--- |
| ビルドツール | Vite（`^8.4.6`、`viewer/vite.config.ts`） |
| 言語 / 型検査 | TypeScript（`^7.1.2`、`strict: true` / `noUnusedLocals` / `noUnusedParameters` / `noFallthroughCasesInSwitch` / `noEmit: true`） |
| 3D 描画 | Three.js（`^0.188.0`） |
| ユニットテスト | Vitest（`^5.1.2`、`viewer/vitest.config.ts`、`src/core/**/*.test.ts`） |
| ベースパス | `VITE_BASE_PATH` 環境変数（既定: `/carvo-web/viewer/`）。`viewer/vite.config.ts` と `scripts/assemble-dist.mjs` の双方で参照 |
| 出力先 | `viewer/dist/`（統合スクリプトが `dist/viewer/` へコピー） |

プライバシー不変条件として、ユーザーデータはすべてブラウザメモリ内のみで処理し、外部サーバーへ送信しません。`viewer/index.html` の CSP `<meta>` タグ（`connect-src 'none'`）でも外部通信を機械的に遮断しています。

### 3.2 モジュール構成（実装済み）

※ UI 調整で陳腐化しやすい色コードやカメラ座標などの数値定数は本文に固定せず、構造と責務を定義します。

| 層 / ファイル | 責務 |
| :--- | :--- |
| `viewer/src/core/types.ts` | 共通ドメイン型（`ImuRawSample`, `SessionMetadata`, `LoadedRun`, `SampledPose`, `Stance`, `SlotViewAdjust`, `GpsTrack`, `WaveformSeries`, `RidingNeutralOffset` 等）および装着位置→ロール軸マッピング |
| `viewer/src/core/parser.ts` | `imu.csv`（BOM/CRLF/ヘッダー名解決/欠損行スキップ/200,000 行上限/`baseElapsedMs`）・`summary.json`・`ai_bundle.json`（`schema_version: 1`、`downsampled_gps` 抽出）のパースおよび 2 スロット向けファイル自動ペアリング（`pairSessionFiles`：`gps.csv` 同伴対応・GPS 単独投入拒否） |
| `viewer/src/core/gps.ts` | `gps.csv` パース（50,000 行上限・ヘッダーのみ正常受理）・`imuBaseElapsedMs` 時刻整列・`accuracy_m <= 15.0` フィルタ・2 ラン ENU 投影（5 km 共有/分離・10 m 最小スパンガード）・最寄り時刻検索・累積距離算出 |
| `viewer/src/core/orientation.ts` | Carvo SSOT 準拠の基準姿勢解決（`quaternion_ref` → 先頭有効 `quaternion` → 重力フォールバック符号反転）、横向き腰装着（`Waist` かつ `sin(30°)` 縮退時）の端末長辺 `Y` 水平射影自動切替、世界鉛直 Yaw/Tilt 分解（`decomposeWorldYawAndTilt`）、右手正規直交基底による Three.js 相似変換、最短経路 SLERP |
| `viewer/src/core/fallLine.ts` | 座標非依存の鉛直旋回角速度（$\vec{\omega} \cdot \hat{u}_{\text{curr}}$）、2.5 秒持続窓の停止区間検出・滑走開始時刻算出、滑走区間限定ゼロ位相ローカルフォールライン相対 Yaw、定数サブサンプリングによるオプトイン滑走ニュートラル補正、180° 反転ヒント推定、最大 1,500 バケット波形圧縮 |
| `viewer/src/core/viewAdjust.ts` | O(1) スロット別装着向き回転（`-180°..+180°`）・オプトインニュートラル補正・相対 Yaw 左乗算（$q_Y(\Delta\psi) \otimes q_{\text{tilt}}$）・最短角補間（`wrapPi` / `lerpAngleRad`） |
| `viewer/src/core/loadFilter.ts` | 5Hz 2 次 Butterworth LPF（12Hz 以上時適用・低レート `ai_bundle.json` はバイパス）による合成荷重 G 算出、GPS/フォールライン/ニュートラル補正/波形統合構築、`summary.json` 行数/尺不一致警告 |
| `viewer/src/core/playback.ts` | 2 ラン統合タイムライン（`0..max(durA, durB)`）・再生速度（`0.25x` / `0.5x` / `1.0x`）・シーク・相対 Yaw 最短角補間・速度/距離補間・終了ランの最終姿勢クランプ |
| `viewer/src/core/viewFormat.ts` | 時刻・メタ情報・姿勢/速度テレメトリ・ニュートラル補正角バッジ・シークバー変換の純粋フォーマッタ |
| `viewer/src/scene/rig.ts` | 横乗りスタンス対応 1 点腰 IMU リグ（Regular/Goofy バインディング向き・トゥ/ヒール色識別エッジ・腰前面バー・荷重リング）、`applySlotViewAdjust` の O(1) 反映、明示 `disposeRiderRig` |
| `viewer/src/scene/viewerScene.ts` | Three.js シーン、`OrbitControls` 自由視点（`enableDamping = false`・距離/極角制限・一時停止中 `change` 即描画）、カメラ 3 視点プリセット（再クリック同期リセット）、決定論的 `+Z` スクロール床グリッド、リサイズ・WebGL コンテキストロスト・リソース破棄制御 |
| `viewer/src/ui/minimap.ts` | オフスクリーン `<canvas>` キャッシュ付き 2D ENU コースミニマップ（速度帯色分け・現在位置/方位矢印・クリック/ドラッグ最寄り時刻シーク・GPS 欠損時自動非表示・`dispose()`） |
| `viewer/src/ui/waveform.ts` | オフスクリーン `<canvas>` キャッシュ付き下部タイムライン波形スクラブバー（速度・左右ターン旋回角速度・合成 G・停止区間グレー帯・`max(durA, durB)` 横軸統一・クリック/ドラッグシーク・`dispose()`） |
| `viewer/src/ui/controls.ts` | 2 スロット（Primary / Ghost）D&D・ファイル選択、スロット別装着向き/180° 反転/スタンス/相対 Yaw/水平補正 UI、カメラ 3 視点、再生/速度/滑走開始ジャンプ/シークバー、左上折りたたみパネル（モバイル読込時自動折りたたみ）、`textContent` 専用エラー/警告表示 |
| `viewer/src/main.ts` | `preview` / `loaded` モード分離と `core/`・`scene/`・`ui/`（`minimap` / `waveform` / `controls`）の薄い結線 |

### 3.3 ライフサイクル・アクセシビリティ防御（実装済み）

| 対象 | 現行挙動 |
| :--- | :--- |
| `prefers-reduced-motion: reduce` | プレビュー時は静止フレーム描画。比較再生モードでモーション軽減が有効化された場合は自動再生を停止し、解除時も手動一時停止を意図せず再開しない（`OrbitControls` ドラッグ時は `change` イベントで単発再描画） |
| `visibilitychange`（`document.hidden`） | タブ非表示時に `requestAnimationFrame` を停止し、復帰時は手動一時停止中を除き再開 |
| `ResizeObserver` + `window.resize` | 3D ビューポート・ミニマップ・波形キャンバスのサイズ変化に追従してオフスクリーンキャッシュと描画を更新 |
| `webglcontextlost` / `webglcontextrestored` | `preventDefault()` で復帰待機を許可し、喪失時はループ停止・復帰時に再開 |
| WebGL 初期化失敗 | `try/catch` で捕捉し、`.canvas-fallback` 要素とステータス領域に案内文を表示 |
| `pagehide` | アニメーション停止、全イベントリスナー・`ResizeObserver` 解除、`minimap.dispose()`・`waveform.dispose()`・`ui.dispose()`・`controls.dispose()`・`disposeRiderRig`・`grid.dispose()`・`renderer.dispose()` を実行 |

### 3.4 現行範囲と今後の予定

- **実装済み（Phase 1 MVP ＋ 実滑走リンク感向上）:** 2 スロット読み込み（`imu.csv` / `summary.json` / `gps.csv` / `ai_bundle.json`）、横向き腰装着自動検出・スロット別装着向きオフセット（`-180°..+180°` / 180° 反転・ヒント）、Regular/Goofy 横乗りスタンスリグ、ローカルフォールライン相対 Yaw・オプトイン滑走ニュートラル補正、決定論的スクロール床グリッド、`OrbitControls` 自由視点、2D ENU コースミニマップ、下部タイムライン波形スクラブバー（停止区間グレー帯・滑走開始ジャンプ）、`style-src 'self'` / `connect-src 'none'` CSP、コアユニットテスト 9 スイート 52 ケース。
- **今後の拡張（Phase 2 残項目）:** ターン位相自動同期（正規化ループ）、左右ミラー反転トグル、`MediaRecorder` WebM クリップ書き出し、3D ワールド空間追従モード等の発展機能。

---

## 4. 統合ビルドと自動検証（`scripts/assemble-dist.mjs`）

`site/` と `viewer/dist/` を `dist/` にまとめ、公開前に壊れた成果物が出ないよう機械検証を行います。

### 4.1 統合手順

1. `site/` と `viewer/dist/` の存在を確認。
2. `verifyZeroJsInStaticSite(siteDir)` と `verifyNoPlaceholders(siteDir)` を実行（違反があれば既存 `dist/` を消す前に即終了）。
3. `dist/` を削除して再作成。
4. `site/` を `dist/` へ、`viewer/dist/` を `dist/viewer/` へコピー。
5. GitHub Pages の Jekyll 処理を抑止するため `dist/.nojekyll` を生成。
6. 必須ファイル確認と全 HTML の内部リンク検証を実行。

### 4.2 5 種の自動検証

| # | 検証項目 | 実装 | 内容 |
| :--- | :--- | :--- | :--- |
| 1 | 入力ディレクトリ確認 | `existsSync(siteDir)` / `existsSync(viewerDistDir)` | `site/` または `viewer/dist/` 欠損時に即エラー終了 |
| 2 | ゼロ JS 検証 | `verifyZeroJsInStaticSite(siteDir)` | `site/` 配下の HTML に `/<script\b/i`（大文字小文字区別なし）があれば失敗 |
| 3 | プレースホルダー検証 | `verifyNoPlaceholders(siteDir)` | `site/` 配下の HTML に `data-placeholder=` があれば失敗 |
| 4 | 必須 20 ファイル確認 | `requiredFiles` | 静的 8 HTML、`viewer/index.html`、`assets/styles.css`、アイコン 3 種、`og-image.png`、スクリーンショット 5 枚、`.nojekyll` の存在を検証 |
| 5 | 内部リンク・アセット検証 | `verifyInternalLinks(outDir)` | 全 9 HTML（静的 8 + `viewer/index.html`）の `href` / `src`（空文字・`#`・`//`・外部 URL・`mailto:`・`tel:`・`data:` を除外し、`?`/`#` 以降を除去）について、先頭 `/` のパスは `siteBasePath` 配下か、相対パスは `dist/` 外へ脱出しないか（`!relToDist.startsWith('..')`）を確認し、実在ファイルへ解決するかを検証 |

---

## 5. CI / GitHub Pages デプロイと品質ゲート

### 5.1 GitHub Actions ワークフロー

| ワークフロー | トリガー | 主な実行内容 |
| :--- | :--- | :--- |
| `.github/workflows/ci.yml` | PR / `main` push | Node 22 → `viewer/` で `npm ci` → `npm run typecheck` → `npm test` → `npm run build` → `node scripts/assemble-dist.mjs` |
| `.github/workflows/deploy-pages.yml` | `main` push / 手動実行（`workflow_dispatch`） | 同ビルド手順 → `configure-pages` / `upload-pages-artifact`（`dist`）→ `deploy-pages`（`github-pages` 環境） |

### 5.2 ローカル決定論的ゲート（`.factory/gates.sh`）

`.factory/gates.conf` の定義に基づき、必須ゲートが実行できない場合は `GREEN` にせず `MISCONFIGURED`（exit 2）で停止します。

| レベル | 実行内容 | 必須ゲート（`gates.conf`） |
| :--- | :--- | :--- |
| `fast` | `viewer` 型チェック（`typecheck`）+ `site/` ゼロ JS / プレースホルダー検査 | `types lint` |
| `full` | `fast` + `viewer` ビルド + `node scripts/assemble-dist.mjs` + `viewer` ユニットテスト（`npm test`） | `types lint test build` |
| `deep` | `full` + 日英 8 ページ存在確認（ゼロ JS は `fast` の `lint` で検査） + `npm --prefix viewer audit --audit-level=high` | `types lint test build architecture audit` |

### 5.3 ドキュメント分割トリガー

本ファイルは現行規模（`site/` + `viewer/` Phase 1 MVP）に合わせた単一構成です。今後の Phase 2 拡張で本ファイルが **350 行を超えた場合**、またはビューア固有設計が大きく成長した場合は、`docs/viewer-design.md` への切り出しを検討します。

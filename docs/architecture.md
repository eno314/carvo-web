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

## 3. 3D ゴースト比較ビューア土台（`viewer/`）

### 3.1 技術スタック・設定

| 項目 | 現行構成 |
| :--- | :--- |
| ビルドツール | Vite（`^8.4.6`、`viewer/vite.config.ts`） |
| 言語 / 型検査 | TypeScript（`^7.1.2`、`strict: true` / `noUnusedLocals` / `noUnusedParameters` / `noFallthroughCasesInSwitch` / `noEmit: true`） |
| 3D 描画 | Three.js（`^0.188.0`） |
| ベースパス | `VITE_BASE_PATH` 環境変数（既定: `/carvo-web/viewer/`）。`viewer/vite.config.ts` と `scripts/assemble-dist.mjs` の双方で参照 |
| 出力先 | `viewer/dist/`（統合スクリプトが `dist/viewer/` へコピー） |

プライバシー不変条件として、将来ファイル読み込みを実装する際もユーザーデータをブラウザメモリ内のみで処理し、外部へ送信しません。

### 3.2 現行プレビュー構造（`viewer/src/main.ts`）

※ UI 調整で陳腐化しやすい色コードやカメラ座標などの数値定数は本文に固定せず、構造と責務を定義します。

- **リグ構成（`CarvoPreviewRig`）:** `root`（グループ）、`waistPlate`（腰 1 点 IMU 位置を表すプレート）、`loadRing`（接地荷重リング）の参照を保持。ボードデッキ・ノーズマーカー・支柱とあわせて構成。
- **比較表示:** 実線（メインラン側）とワイヤーフレーム透過（ゴースト側）の 2 リグを配置し、位相をずらしたカービングプレビューを `applyPreviewPose` で駆動。

### 3.3 ライフサイクル・アクセシビリティ防御（実装済み）

| 対象 | 現行挙動 |
| :--- | :--- |
| `prefers-reduced-motion: reduce` | アニメーションループを停止し、静止フレームを描画してステータス文言を更新 |
| `visibilitychange`（`document.hidden`） | タブ非表示時に `requestAnimationFrame` を停止し、復帰時に再開 |
| `ResizeObserver` + `window.resize` | コンテナサイズ変化に合わせてカメラのアスペクト比とレンダラーサイズを追従（静止時は再描画） |
| `webglcontextlost` / `webglcontextrestored` | `preventDefault()` で復帰待機を許可し、喪失時はループ停止・復帰時に再開 |
| WebGL 初期化失敗 | `try/catch` で捕捉し、`.canvas-fallback` 要素とステータス領域に案内文を表示 |
| `pagehide` | アニメーション停止、全イベントリスナー・`ResizeObserver` 解除、`renderer.dispose()` を実行 |

### 3.4 現行範囲と今後の予定（`carvo-web#3`）

- **実装済み（土台）:** WebGL プレビューアニメーション、レスポンシブ／フォールバック制御、案内オーバーレイ表示。
- **準備中（`viewer/index.html`）:** `imu.csv` / `summary.json` / `ai_bundle.json` のドロップゾーン UI は `aria-disabled="true"` の表示プレビューのみ。ファイル読み込み・キャリブレーション補正・同期再生・UI コントロールは `carvo-web#3` の本実装で追加予定。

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
| `.github/workflows/ci.yml` | PR / `main` push | Node 22 → `viewer/` で `npm ci` → `npm run typecheck` → `npm run build` → `node scripts/assemble-dist.mjs` |
| `.github/workflows/deploy-pages.yml` | `main` push / 手動実行（`workflow_dispatch`） | 同ビルド手順 → `configure-pages` / `upload-pages-artifact`（`dist`）→ `deploy-pages`（`github-pages` 環境） |

### 5.2 ローカル決定論的ゲート（`.factory/gates.sh`）

`.factory/gates.conf` の定義に基づき、必須ゲートが実行できない場合は `GREEN` にせず `MISCONFIGURED`（exit 2）で停止します。

| レベル | 実行内容 | 必須ゲート（`gates.conf`） |
| :--- | :--- | :--- |
| `fast` | `viewer` 型チェック（`typecheck`）+ `site/` ゼロ JS / プレースホルダー検査 | `types lint` |
| `full` | `fast` + `viewer` ビルド + `node scripts/assemble-dist.mjs`（`viewer/package.json` に `scripts.test` があれば `test` も実行） | `types lint build` |
| `deep` | `full` + 日英 8 ページ存在確認（ゼロ JS は `fast` の `lint` で検査） + `npm --prefix viewer audit --audit-level=high` | `types lint build architecture audit` |

> **現在のテスト状況:** `viewer/package.json` には自動ユニットテスト（`scripts.test`）がまだ未整備のため、`full` 実行時は `test` がオプション `SKIP` として明示されます。テスト導入時に `.factory/gates.conf` の `REQUIRED_FULL` へ `test` を昇格します。

### 5.3 ドキュメント分割トリガー

本ファイルは現行規模（`site/` + `viewer/` 土台）に合わせた単一構成です。`carvo-web#3` の本実装で本ファイルが **350 行を超えた場合**、またはビューア固有設計が大きく成長した場合は、`docs/viewer-design.md` への切り出しを検討します。

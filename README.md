# carvo-web

Carvo（スノーボード・サーフスケート滑走フォームロガー）の公式公開 Web リポジトリです。
GitHub Pages（`https://eno314.github.io/carvo-web/`）で以下の 2 層構成をホスティングします。

## ディレクトリ構成

| パス | 役割 |
| :--- | :--- |
| `site/` | 静的 HTML + CSS のみ（JavaScript ゼロ）で生成する公式サイト・法務ドキュメント（Play 審査クローラ対策） |
| `site/index.html` / `site/en/index.html` | トップページ（日英） |
| `site/privacy/` / `site/en/privacy/` | プライバシーポリシー（日英、Health Connect Limited Use 準拠） |
| `site/terms/` / `site/en/terms/` | 利用規約・免責事項（日英） |
| `site/support/` / `site/en/support/` | サポート・FAQ・クローズドテスト案内（日英） |
| `viewer/` | 3D ゴースト比較ビューア（Vite + TypeScript + Three.js、`carvo-web#3` 土台） |
| `scripts/assemble-dist.mjs` | `site/` と `viewer/dist/` を `dist/` に統合し、必須ファイルを検証するスクリプト |

## ローカル開発・ビルド

```bash
# 3D ビューア開発サーバー起動
cd viewer
npm install
npm run dev

# 本番ビルド検証（ルートディレクトリ）
cd viewer && npm run typecheck && npm run build && cd ..
node scripts/assemble-dist.mjs
```

カスタムドメイン等でルートパスが異なる場合は、`VITE_BASE_PATH` 環境変数（デフォルト: `/carvo-web/viewer/`）でベースパスを上書きできます。

## GitHub Pages 有効化手順

1. リポジトリの **Settings → Pages** を開く
2. **Build and deployment → Source** を **GitHub Actions** に変更する
3. `main` ブランチへマージ（または Actions タブから `Deploy Pages` を手動実行）すると自動公開されます

## ドキュメント・品質ゲート

- [技術設計・アーキテクチャ](docs/architecture.md) — 2 層構成・`viewer/` 土台・`assemble-dist.mjs` 検証仕様・CI/Pages・公開前プレースホルダー差し替えチェックリスト
- [AI エージェント・開発者ガイドライン](AGENTS.md) — 設計上の不変条件と運用ルール
- [Factory 憲章（品質・レビュー制約）](docs/factory/CHARTER.md) — `LOAD_BEARING` パス・ゲート基準・停止条件

```bash
./.factory/gates.sh fast   # 型チェック + site/ ゼロ JS / プレースホルダー検査
./.factory/gates.sh full   # + viewer ビルド + assemble-dist.mjs 検証
./.factory/gates.sh deep   # + 日英 8 ページ検証 + npm audit
```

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

## Play Store 公開前のプレースホルダー差し替えチェックリスト

公開前に以下の `data-placeholder` 箇所を確定した情報へ差し替えてください。

- [x] `DEVELOPER_NAME` — 確定した開発者名（`eno314 / Muramu`、Play Console の表示名と一致させる）
- [x] `CONTACT_EMAIL` — 公開問い合わせ用メールアドレス（`eno314.muramu.dev@gmail.com`）
- [x] `EFFECTIVE_DATE` — 制定日 / 最終改定日（`2026年12月27日` / `2026-12-27`）
- [ ] `PLAY_STORE_URL` — 現在は「Google Play 公開準備中」表示（プレースホルダー解除済み）。一般公開後にストア URL のリンクへ差し替え
- [x] `FEEDBACK_FORM_URL` — クローズドテスト・フィードバック窓口（公開連絡先メールへの `mailto:` リンクを案内）

残っているプレースホルダーは以下のコマンドで確認できます：

```bash
grep -rn 'data-placeholder=' site/
```

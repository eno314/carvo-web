# AGENTS.md — carvo-web

Carvo 公式公開 Web サイト・法務ドキュメント・3D ゴースト比較ビューア（GitHub Pages）のリポジトリで作業する AI エージェントおよび開発者向けのガイドラインです。

## 構成

- `site/`: 静的 HTML + CSS のみの公式サイト・法務ドキュメント（日英）
- `viewer/`: Vite + TypeScript + Three.js によるブラウザ完結型 3D ゴースト比較ビューア
- `scripts/assemble-dist.mjs`: `site/` と `viewer/dist/` を `dist/` に統合・検証するスクリプト

## 設計上の不変条件（Invariants）

1. **静的サイトのゼロ JS 維持:** `site/` 配下の HTML には `<script>` タグを含めない（Play 審査クローラ対策）。
2. **プレースホルダー残存ゼロ:** `site/` 配下に未解決の `data-placeholder=` 属性を残さない。
3. **日英ページの対称性:** `site/`（日本語）と `site/en/`（英語）のページ構成・主要案内を一致させる。
4. **法務ページの慎重なレビュー:** `privacy/` および `terms/`（日英）は `LOAD_BEARING` 対象であり、必ず人間が精読して変更を承認する。
5. **クライアント完結の徹底:** `viewer/` はブラウザ内のみで動作させ、ユーザーのセンサーデータを外部サーバーへ送信しない。

## 品質ゲート・コマンド

- 憲章・制約: `docs/factory/CHARTER.md`
- 決定論的ゲート:
  - `./.factory/gates.sh fast`（`viewer` 型チェック + `site/` ゼロ JS・プレースホルダー検査）
  - `./.factory/gates.sh full`（+ `viewer` ビルド + `node scripts/assemble-dist.mjs`、テスト導入時は `test` 実行）
  - `./.factory/gates.sh deep`（+ 8 ページ存在・ゼロ JS 検証 + `npm audit --audit-level=high`）
- 負のテスト証明: `./.factory/scripts/prove-test.sh <base-ref> -- <test command...>`
- **報告ルール:** `.factory/gates.sh` 末尾の `FACTORY_GATES:` 行を一字一句そのまま引用する。

## 運用ルール

- **`main` へ直接コミットしない。** 常にトピックブランチを切って PR 経由で変更する。
- PR の承認・マージは人間のみが行う。
- `docs/factory/CHARTER.md`・`.factory/**`・`.github/workflows/**`・本 `AGENTS.md` を人間の明示指示なしに書き換えない。
- Public リポジトリのため、秘密情報・個人情報・未公開情報をコミットしない。

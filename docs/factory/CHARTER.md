# Factory Charter — carvo-web

本ファイルは **`eno314/carvo-web` における開発・品質・レビュー制約** です。人間の明示指示なしにエージェントが本ファイルを書き換えてはいけません。

```text
CHARTER_STATUS: ready
```

---

## 1. Tier

```text
TIER: oss
```

Public リポジトリであり、GitHub Pages で公開中の公式サイトおよび Google Play 審査対象の法務ドキュメントを含むため、慎重な確認と人間承認を前提とします。

---

## 2. Load-bearing paths（保護対象パス）

以下のパスへの変更は原則仕様・設計レビュー（`ready-to-spec`）以上とし、`deep` ゲートと人間精読を必須とします。

```text
LOAD_BEARING:
  - "site/privacy/**"
  - "site/en/privacy/**"
  - "site/terms/**"
  - "site/en/terms/**"
  - "scripts/assemble-dist.mjs"
  - "viewer/package.json"
  - "viewer/package-lock.json"
  - "docs/factory/CHARTER.md"
  - ".factory/**"
  - ".github/workflows/**"
  - "AGENTS.md"
```

---

## 3. 既存テストファイルのルール

```text
TESTS_ARE_LOAD_BEARING: true
```

人間の明示承認なしに既存テストファイルを編集してはいけません（新規テストファイルの追加は許可）。

---

## 4. 自動化可否（Triage 基準）

```text
AUTOMATABLE:
  - README.md やサポートページの誤字・表現修正（日英整合を崩さない範囲）
  - ゼロ JS 制約とリンク検証を壊さない軽微な CSS 調整
  - viewer/ への新規ユニットテスト追加

NEEDS_SPEC:
  - 3D ゴースト比較ビューアの機能追加・UI 設計変更
  - プライバシーポリシー・利用規約の改定
  - 外部依存パッケージの追加・メジャー更新（viewer/package.json）
  - 5 ファイルを超える変更
  - LOAD_BEARING パスに触れる変更

NEVER_AUTOMATE:
  - PR の承認・マージ判断
  - 法務文言・公開ポリシーの最終確定
  - プロダクト方針の決定
  - 本 Charter に記載のない事項（Default-deny: 停止して確認）
```

### 日次自動メンテナンス例外枠（`carvo-daily-maintenance`）

定期実行されるクラウド自動化経由で日次メンテナンスを行う場合に限り、事前対話承認なしで PR 作成まで進めることを許可します。

- **許可（Open PR 可）:** 非 `LOAD_BEARING` パスの安全なリファクタリング・TypeScript 型 / Lint 修正・`viewer/` への新規ユニットテスト追加（`full` ゲート `GREEN` かつ独立検証 `accepted` の場合）。
- **許可（Draft PR 必須）:** `viewer/package.json` / `viewer/package-lock.json` の安定版パッチ・マイナー更新（alpha/beta/rc 除外）および `npm audit` 脆弱性修正（`deep` ゲート必須）。
- **禁止:** メジャーバージョンアップの自動適用（Issue 起票のみ）、法務ページ（`site/privacy/**`, `site/en/privacy/**`, `site/terms/**`, `site/en/terms/**`）の変更、`site/` のゼロ JS 違反、既存テストファイルの編集、`CHARTER.md` / `AGENTS.md` / `.factory/**` / `.github/workflows/**` の変更、400 行超のプロダクトコード差分、独立検証の省略、PR の承認・マージ。

---

## 5. 完了定義（Definition of Done）

```text
DONE:
  - ./.factory/gates.sh が必要レベルで FACTORY_GATES status=GREEN
  - 既存テストファイルが未改変、または人間の明示承認済みであること
  - 変更が対象タスクの done_when のみを達成し、プロダクトコード（viewer/src/** の *.test.ts 除く・viewer/index.html・site/**・scripts/**）の変更行が 400 行以内であること（テスト・自動生成ロックファイル・ドキュメント類は機能単位でまとまっていれば対象外）
  - テストが追加された変更では prove-test.sh で負の証明が確認されていること
  - PR に安全性根拠（Why this is safe）と確認すべきポイントが明記されていること
```

> **補足:** 現時点で `viewer/` には自動ユニットテストスクリプトが未整備のため、`REQUIRED_FULL` は `types lint build` としています。`viewer/package.json` に `test` スクリプトを導入したタイミングで `REQUIRED_FULL` へ `test` を昇格します。

---

## 6. ゲートレベル

```text
GATES:
  default: full
  load_bearing: deep
  docs_only: fast
```

- `fast`: `viewer` TypeScript 型チェック + `site/` ゼロ JS / プレースホルダー検査
- `full`: `fast` + `viewer` ビルド + `node scripts/assemble-dist.mjs`（`scripts.test` が存在すれば実行）
- `deep`: `full` + 8 ページ存在・ゼロ JS 確認 + `npm audit --audit-level=high`

---

## 7. 停止条件（Stop conditions）

```text
STOP_IF:
  - 同じ項目で gates.sh が 2 回連続 RED
  - 必須ゲートが MISCONFIGURED（exit 2）
  - 未承認の LOAD_BEARING パスへの変更が必要になった
  - プロダクトコードの差分が 400 変更行を超える（テスト・自動生成ロックファイル・ドキュメント類は対象外）
  - 1 回の確認後も曖昧さが残る
  - レビュー待ち（factory:awaiting-review 付き Issue またはオープン PR の多い方）が 3 件を超えている
```

---

## 8. 制約レビュー履歴

```text
LAST_REVIEWED: 2026-12-29
NEXT_REVIEW: 2027-01-29
```

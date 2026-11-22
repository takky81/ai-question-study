# Research & Design Decisions

## Summary

- **Feature**: `question-exchange`
- **Discovery Scope**: Extension（app-foundation、subject-catalog、quiz-session の契約の上に、出力・取込・交換フォーマット・生成 skill を追加する。コードベースは未実装で、上流の design.md の契約を前提とする）
- **Key Findings**:
  - 取込 RPC は、上流の RPC（`save_question`、`move_keyword`、`set_question_disabled`）と内部関数 `quiz_private.resolve_question_flags` を同じトランザクション内で呼ぶことで、選択肢の論理削除・ID 不変・正解1つの遅延検査・フラグ解消の意味を再定義せずに再利用できる
  - 「プレビュー後の変更の検出」は、プレビュー作成時に対象のキーワード・問題の `updated_at` を記録し、取込 RPC の先頭で `for update` で行を固定して比較する楽観的同時実行制御で満たせる。上流のテーブルは共通トリガーで `updated_at` を更新するため、列の追加は不要
  - 交換フォーマットの正本を TS の型と検証関数に置き、skill 用のフォーマット文書と例のファイルを単体テストで照合すると、新しい npm 依存（JSON Schema 検証ライブラリ）なしでドリフトを防げる

## Research Log

### 上流契約の確認

- **Context**: 上流の契約を再定義しないため
- **Sources Consulted**: `.kiro/specs/app-foundation/design.md`、`.kiro/specs/subject-catalog/design.md`、`.kiro/specs/quiz-session/design.md`
- **Findings**:
  - app-foundation: `APP_ROUTES`／`AppRoute`（`nav.group = 'manage'`）、`fetchAllPages(fetchPage, context)`（1,000 件ずつ、失敗時は全体失敗）、`supabase`、`useAuth`、テーマトークン `--c-correct`、共通 class `.mark-correct`、`.focus-ring`、`.tap-target`
  - subject-catalog: テーブル `subjects`、`keywords`、`questions`、`choices`、`question_keywords`、`questions.disabled_at`／`disabled_reason`／`deleted_at`、`choices.removed_at`、ビュー `servable_questions`、SQL 関数 `keyword_subtree_ids`、RPC `save_question(p jsonb)`（`QuestionInput` 相当の JSON。`id` なしで新規、入力にない選択肢に `removed_at`）、`move_keyword`、`set_question_disabled`、TS の `validateQuestion`（`error`／`warning`）、`QuestionInput`、`buildKeywordTree`、`keywordPath`、`keywordSubtreeIds`。キーワードの兄弟名は `unique nulls not distinct (subject_id, parent_id, name)`、循環はトリガー `keyword_cycle`
  - quiz-session: テーブル `question_flags`（`status` は `open`／`resolved`）、ビュー `question_stats`（`retention` を含む、出題対象のみ）、`keyword_stats`（部分木を含む）、`QUESTION_FLAGS`／`QuestionFlagId`／`QuestionFlagStatus`（`src/features/quiz/flags.ts`）、内部関数 `quiz_private.resolve_question_flags(p_question_ids uuid[]) returns integer`（`authenticated` に `execute`、PostgREST 非公開）。取込 RPC は `question_flags` に直接書き込まない
- **Implications**: 本 spec は新しい migration と `src/features/exchange/` を追加し、`routes.tsx` に行を足すだけで上流のファイルを変更しない

### 出力の取得方式

- **Context**: 出力は 1,000 件を超えても欠落なく取得する必要がある（2.9）
- **Findings**: PostgREST は `setof` を返す RPC にも `range` を適用でき、`fetchAllPages` が使える。問題・選択肢・フラグを別々の RPC で取得すると、取得の合間に変更が入る可能性がある
- **Implications**: 3つの RPC が同じ内部関数で対象の問題 ID を決め、安定した順序で返す。クライアントの `buildExportFile` が整合性（選択肢のない問題、正解が1つでない問題）を検査し、不整合なら「出力中にデータが変更されました」として全体を失敗させる

### 交換フォーマットの検証方式

- **Context**: スキーマ検証を出力・取込・skill で共有する（3.9、4.2、4.3）
- **Findings**: subject-catalog と同様に npm 依存を追加しない方針。フォーマットは操作の種類が少なく、手書きの検証関数で十分に表現できる
- **Implications**: `format.ts`（型と定数）と `parse.ts`（未知の値を検証して型付きの値と問題箇所の一覧を返す）を正本とし、skill 側の英語のフォーマット文書と例のファイルを `formatDoc.test.ts` で照合する

### 生成 skill の構成

- **Context**: skill 本体は英語、生成内容は日本語。作問原則とフラグの表は `product.md` が正本（9.2〜9.4）
- **Findings**: 作問原則を skill に複写するとドリフトする。skill は実行時に `.kiro/steering/product.md` を読めばよい
- **Implications**: `.claude/skills/question-authoring/SKILL.md` は手順・フラグごとの対処方針・自己点検・報告形式だけを持ち、原則は `product.md` を読む。フォーマットは `references/exchange-format.md` と `references/example-import.json` を読む

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
| -------- | ------------- | ----------- | --------------------- | ------- |
| 取込を1つの RPC で上流 RPC を呼んで適用 | クライアントで検証・差分計算、DB では競合検査と適用だけ | 上流の意味を再利用、原子性 | 上流 RPC の引数形式に依存 | 採用。依存を Revalidation Triggers に記載 |
| 取込 RPC がテーブルへ直接書き込む | 上流 RPC を使わない | 依存が少ない | 選択肢の論理削除・position 退避などを再実装 | 不採用 |
| 出力を単一の jsonb RPC で返す | 1回で全体を取得 | スナップショットが一貫 | 1,000 行上限の方針から外れ、巨大な単一応答 | 不採用 |

## Design Decisions

### Decision: フラグを解消する「修正」の範囲

- **Context**: brief が要件定義で決めるよう求めた項目
- **Alternatives Considered**:
  1. 取込ファイルに含まれた問題すべて
  2. 実際に内容が変わった問題（解説のみの変更を含む）
  3. 2 に加えて無効化した問題
- **Selected Approach**: 2。差分計算で「変更なし」の問題を適用対象から除き、残った修正の問題 ID だけを `resolve_question_flags` に渡す
- **Rationale**: 変更のない問題のフラグを消すと、未解消のフラグが「未対応」を表さなくなる。解説の追記は `needs_explanation` への対処そのもの。無効化はフラグの原因を直しておらず、有効に戻したときに指摘が必要になる
- **Trade-offs**: 無効化した問題のフラグが未解消のまま残るが、既定の出力は無効の問題を含めないため、生成の入力にはノイズにならない

### Decision: 無効化された問題の出力

- **Selected Approach**: 既定では含めず、条件で含められる。削除済みは常に含めない
- **Rationale**: 生成の入力を出題対象に絞りつつ、無効化した問題を直して再利用する経路を残す（ただし取込で有効化はできないため、手動で有効に戻す）

### Decision: 選択肢の削除・差し替え

- **Selected Approach**: 修正する問題は選択肢の全体を記述し、`save_question` の規則（ID 付き＝更新、ID なし＝追加、記述なし＝`removed_at`）に従う。意味が変わる差し替えは ID なしで書くことを skill の規則にする
- **Rationale**: 解答履歴は `choices.id` を参照するため、ID を別の意味に流用すると過去の解答の意味が変わる

### Decision: プレビュー後の変更の検出

- **Selected Approach**: プレビュー時に対象（更新・無効化する問題、改名・移動するキーワード、追加・移動先の親、紐づけ先のキーワード）の `updated_at` を `expected` として適用ペイロードに含める。取込 RPC は `for update` で固定して比較し、不一致・消失なら `stale_preview` で全体を中止する
- **Rationale**: 列の追加なしで実現でき、上流のどの経路の変更（手動編集、削除、別の取込）も検出できる
- **Trade-offs**: 対象外の要素（無関係なキーワードの追加など）は検出しないが、兄弟名の衝突は一意制約で失敗するため不整合にはならない

### Decision: 改名の一時衝突の回避

- **Selected Approach**: 改名は2段階（いったん `name || ' ' || id` に退避してから最終名にする）で行い、入れ替えのような改名でも一意制約に一時的に触れないようにする
- **Follow-up**: 移動による一時衝突はまれなため検証で事前に検出し、それでも起きた場合は全体を失敗させる

## Synthesis Outcomes

- **Generalization**: 出力の3つの RPC は対象の問題 ID を決める同じ内部関数 `exchange_private.export_target_ids` を使う
- **Build vs Adopt**: JSON Schema 検証ライブラリは採用せず、手書きの検証関数とテストで照合（依存追加なし）。キーワード木の計算は `@/lib/keywordTree` を採用
- **Simplification**: 取込の適用は上流 RPC の呼び出しに還元し、差分・検証はクライアントの純粋関数に集約する。取込による有効化・削除は扱わない

## Risks & Mitigations

- 上流 RPC の引数形式の変更で取込が壊れる — Revalidation Triggers に記載し、E2E で取込の全操作を検証する
- `quiz_private` の `usage` 権限がないと取込 RPC から呼べない — quiz-session の契約（`authenticated` に `execute`）を前提とし、E2E でフラグの解消を検証する
- 出力中の同時変更による不整合 — `buildExportFile` の整合性検査で全体を失敗させ、再試行を促す
- フォーマット文書と型のドリフト — `formatDoc.test.ts` で項目名・バージョン・例のファイルを照合する

## 2026-11-05: 要件 1.6 の変更（「未出題かどうか」の削除）

- **Context**: 要件 1.6 の統計条件を正答率の範囲と出題数の範囲だけにした。`attempted` 条件は項目ごと削除する
- **Findings**: `supabase/migrations` で `attempted` を読むのは `20261106000000_exchange_export.sql` の `export_target_ids` だけ。`src/features/stats` と `QuestionEditPage.tsx` の同名・類似名は無関係
- **Decisions**: 適用済み migration は編集せず、新しい migration で `export_target_ids` を `create or replace` する。フォーマットの `version` は 1 のまま（実ファイルがなく後方互換が不要）。UI に「未出題だけなら上限 0」の案内は出さない（要件から外したため）

- `.kiro/steering/product.md` — 問題作成の原則、問題フラグの表
- `.kiro/steering/tech.md` — 交換用 JSON、ページング、RPC の規約
- `.kiro/specs/subject-catalog/design.md`、`.kiro/specs/quiz-session/design.md`、`.kiro/specs/app-foundation/design.md` — 上流契約

## 2026-11-07: 出典資料からの作成と推測できる問題の検出（Requirement 11〜14）

- **Context**: 応用情報技術者試験のシラバスから問題を作る。推測で解ける問題を取込前に減らす
- **形態素解析を使わない判断**: 辞書（IPAdic など）は専門用語を未知語にしたり細かく分けたりし、重なりを見たい用語に弱い。文字種の連続と2文字以上の部分文字列なら語の境目のずれも拾え、依存も増えない。一般語の重なりは除外リストで抑える。最初の中分類で誤検出が多ければ再検討する
- **判定を1問ずつにする判断**: まとめて判定させると見落としが増えた経験（所有者）による。1問ずつ独立した文脈で、正解を見せずに判定させ、正解との照合はスクリプトで行う
- **claude -p の調査（CLI 2.1.270）**:
  - `--bare` は認証が `ANTHROPIC_API_KEY` に限られ、サブスクリプションのログインを使えない
  - `--system-prompt` で差し替え、`--tools ""`、`--strict-mcp-config`、`--setting-sources ""`、`--no-session-persistence` で前置きを削れる。`--json-schema` で出力を固定でき、結果は `structured_output` に入る
  - `--effort low` だけでは思考トークンが約 1,000 出た。環境変数 `MAX_THINKING_TOKENS=0` で 0 になった
  - 実測（1問）: 入力約 2,400、出力約 500 トークン、定価換算 約 0.005 USD。`haiku` の別名は claude-haiku-4-5 に解決された。`claude-haiku-5-5` は CLI が `unrecognized_model` の警告を出すが実際には実行される（料金表に未登録なだけ）。実測（Haiku 5.5、1問）: 入力約 1,500、出力約 400〜500（`MAX_THINKING_TOKENS=0` でも思考が約 250〜400 出る）、別に CLI 内部の Haiku 4.5 の呼び出しが約 950 入力ある。定価換算 約 0.01 USD／問。判定の質は著作権の例で一般的な意味の手がかりだけを正しく指摘し、4.5 より観点の区別が明確だった。既定は 5.5 とし、`--model` で 4.5 に切り替えられるようにする
  - Windows で引数に日本語を渡すと出力表示の文字コードが崩れることがあるため、プロンプトは標準入力で渡す
  - 判定例: 定義どおりの説明文に対し「命令パイプライン」を見た目・意味の両方で選んだ。Haiku が知識で解いた可能性もあるため、誤検出の割合を最初の中分類で確認する
- **スクリプトの置き場所**: `scripts/authoring/` に Node.js 24 の型除去で動く `.ts` を置く。`tsconfig.node.json` はすでに `scripts/**/*.ts` を型検査の対象に含む。`src/` は `@/` 別名を Node から解決できないため import しない
- **出典テキスト**: PDF からのテキスト化は所有者の準備作業とし、`exchange-data/<試験名>/` に置く。`exchange-data/` はすでに `.gitignore` に含まれる
- **トークン削減の追加調査（Haiku 5.5）**:
  - CLI 内部の Haiku 4.5 の呼び出し（約 950 入力）は `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` で止まり、メインの入力も 1,449 → 1,180 に減った。判定結果には影響しない
  - 思考トークンは `MAX_THINKING_TOKENS=0`、`alwaysThinkingEnabled: false` のどちらでも 0 にならない（約 280〜420）。Haiku 5.5 はモデル側で思考する。`--effort low` が最小
  - `--json-schema` を外すと入力が約 550 減る。形の崩れはスクリプトの検証と1回の再実行、それでも読めない応答は skill の実行者が生の応答を読んで吸収する（毎回の生の応答はメインのモデルに読ませない）

## 2026-11-08: 判定の指示の改訂（knowledge 欄）

- **Context**: 基礎理論 354 問の判定で 274 問（77%）が推測できるとされ、無作為に 6 問を見ると半分は Haiku が知識で解いたものだった
- **実験**: 回答に `knowledge`（自分の知識で分かる番号）を足し、知識による答えをそこへ逃がす指示で 40 問（前回推測できる 30、推測できない 10）を再判定した。推測できる 30 → 12、推測できない 10 は 0 のまま。残った 12 のうち約 10 は字面で答えが分かる妥当な指摘（スタートビット、同時確率、イメージセンサー、秘密鍵など）。一方、最頻値・ランダムサーチなど字面で分かるのに外れたものもある（解答後のフラグで拾う）。約 1,290 トークン/問
- **Decision**: この指示を採用する。`parseJudgeAnswer` は未知の項目を無視するため、`knowledge` を足しても解析と `interpret` は変えない
- **作問方針の追加**: 用語そのものを正解にする問題は必須ではない（11.7）。字面がそのまま意味を表す用語は、特徴を問う問題や別の語を正解とする問題にする。計算が必要な用語は計算方法を問う（11.12）

## 2026-11-22: 取込による解答履歴のリセット（Requirement 16、17）

- **調査（軽量）**: `answers`・`srs_states` は `guard_direct_write` で直接の書き込みが拒否され、RPC が `quiz.write_via_rpc` を立てて書く。フラグの解消（`quiz_private.resolve_question_flags`）と同じ形の内部関数を足せば、取込と同じトランザクションで削除できる。`answers` を参照する外部キーはなく、`question_stats`・`keyword_stats` は `answers` と `srs_states` から計算するため、削除だけで未出題の扱いになる
- **Decision: 物理削除**: 所有者の選択。集計から外して記録を残す方式も検討したが採らなかった。元に戻せないため、プレビューで件数と出題数を示し、別の確認を必須にする
- **Decision: `update` 専用の任意項目、version は 1 のまま**: 既存の取込用 JSON がそのまま有効で、新規・無効化には履歴の意味がないため
- **Decision: 変更なしへの指定は警告で無視**: 変更なしの問題は適用の対象外という既存の規則（5.6）を崩さないため
- **Decision: サーバーでも部分集合を検査**: `reset_not_modified` で、修正していない問題の履歴を消す誤りを RPC 側でも防ぐ
- **リスク**: プレビュー中に解答が増えても検出しない（解答は問題の `updated_at` を変えないため）。プレビューの出題数と実際の削除件数がずれうるので、結果に `deletedAnswerCount` を表示する

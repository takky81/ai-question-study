# Design Document

## Overview

**Purpose**: 所有者が出題範囲（科目とキーワードの部分木）を選び、SRS に基づく順で問題を解き、正誤・解説・キーワード階層を確認し、問題フラグを残せる「出題セッション」を提供する。あわせて、下流の learning-stats と question-exchange が参照する解答の集計ビュー、問題フラグ、定着率、フラグ解消の内部 SQL 関数を契約として確定する。

**Users**: 所有者はスマートフォン（PC も可）で出題範囲を選び、解答画面で解く。下流 spec の開発者は本 spec のテーブル、ビュー、内部 SQL 関数、TS の定数を契約として利用する。

**Impact**: app-foundation と subject-catalog の上に、出題用の migration と `src/features/quiz/` を追加し、`APP_ROUTES` に学習区分の行を足す。上流のテーブル・ビュー・関数は変更しない。

### Goals

- 解答の記録、SRS 状態の更新、「？」エリアによる `guessable` の付与が1トランザクションで行われ、再試行でも二重に記録されない
- 出題順が「未出題 → 定着率が低い順」で決定的に決まり、定着率が1つの数値として下流から参照できる
- 判定後に、選択と正誤を1つの選択肢内で同時に示し、解説とキーワード階層をモバイルで読める
- 問題ごと・キーワードごと（部分木を含む）の集計が、無効・削除の問題を除いて DB 側で算出される

### Non-Goals

- ヒストグラムなどの統計画面（learning-stats）
- フラグ・集計・定着率の出力、交換用 JSON、取込 RPC（question-exchange）
- 問題・選択肢・キーワードの作成・編集・無効化・削除（subject-catalog）
- 出題セッションの中断・再開、期日（due）による出題の制限

## Boundary Commitments

### This Spec Owns

- テーブル `answers`（解答履歴）、`srs_states`（問題単位の SRS 状態）、`question_flags`（問題フラグと状態）と、その制約・index・RLS・トリガー
- ビュー `question_stats`（問題ごとの集計と定着率）、`keyword_stats`（キーワードごと、部分木を含む集計）
- 定着率の定義と公開値 `question_stats.retention`
- フラグ識別子の TS 定数 `QUESTION_FLAGS` と型 `QuestionFlagId`、`QuestionFlagStatus`（`src/features/quiz/flags.ts`。識別子と表示名の正本は `product.md`）
- RPC: `list_quiz_candidates`、`record_answer`、`save_question_flags`
- 内部 SQL 関数: `quiz_private.srs_next`（SRS の更新計算）、`quiz_private.resolve_question_flags`（フラグの解消。他の RPC の内部からだけ呼ぶ）、`quiz_private.guard_direct_write`（トリガー関数）
- 出題順・セッション進行の純粋関数（`src/features/quiz/order.ts`、`session.ts`）
- 出題範囲の選択画面、解答画面と、`APP_ROUTES` に追加する行
- 解答画面のキーボードショートカットのキー割り当てと一覧（`src/features/quiz/shortcuts.ts`。解答画面の中だけで有効にし、他の画面や共通レイアウトのキー操作は持たない）
- 出題時の選択肢の表示順を決める純粋関数（`src/features/quiz/choiceOrder.ts`。解答画面の表示にだけ使い、問題カタログに登録された順序は変えない）

### Out of Boundary

- subject-catalog のテーブル・`servable_questions`・`keyword_subtree_ids`・`keywordTree.ts`・`validateQuestion` の定義と変更（本 spec は参照のみ）
- 取込 RPC 本体と、どの問題を「修正された」とみなすかの判定（question-exchange が決め、`quiz_private.resolve_question_flags` を呼ぶ）
- フラグ・集計の出力形式（question-exchange）、ヒストグラムのビン分け（learning-stats）
- app-foundation の契約（`AppRoute`、`fetchAllPages`、`AppLayout`、テーマトークン、共通 class、`supabase` client）の変更
- アプリ全体のキーボードショートカットの仕組み（本 spec のショートカットは解答画面の中だけのもので、共通の仕組みにはしない）

### Allowed Dependencies

- app-foundation: `APP_ROUTES`／`AppRoute`（行の追加のみ、`nav.group = 'learn'`）、`fetchAllPages`、`supabase`（`@/lib/supabase`）、`useAuth`、テーマトークン `--c-correct`／`--c-incorrect` と共通 class `.choice-selected`、`.mark-correct`、`.mark-incorrect`、`.focus-ring`、`.tap-target`
- subject-catalog: テーブル `subjects`、`keywords`、`questions`、`choices`、`question_keywords`（読み取りと外部キー参照のみ）、ビュー `servable_questions`、SQL 関数 `keyword_subtree_ids`、TS の `buildKeywordTree`、`keywordPath`、型 `KeywordNode`（`@/lib/keywordTree`）、型 `Subject`、`Keyword`、`QuestionKind`（`@/features/catalog/types`）
- npm パッケージ: 上流が導入済みのもののみ（追加なし）
- 依存方向: `src/features/quiz` → `src/lib`／`src/components`／`@/features/catalog/types`。catalog は quiz を import しない。下流 feature は `@/features/quiz/flags` と、本 spec のビュー・テーブル・`quiz_private.resolve_question_flags` を参照してよい

### Revalidation Triggers

- `answers`、`srs_states`、`question_flags` の列・制約・状態値の変更
- `question_stats`、`keyword_stats` の列名・型・意味（特に `retention`、`correct_rate`、除外条件）の変更
- 定着率の計算式・値域・null の意味の変更
- フラグ識別子の追加・変更（`product.md` の変更を含む）
- `quiz_private.resolve_question_flags` の引数・返り値・権限・配置スキーマの変更、`supabase/config.toml` の `[api] schemas` への `quiz_private` の追加
- 直接書き込みの拒否方式（`quiz.write_via_rpc` 設定）の変更（取込 RPC がフラグを書く場合に影響する）
- 上流の `servable_questions` の条件、`keyword_subtree_ids` の返り値の変更（本 spec の集計に波及する）
- 共通レイアウト（`AppLayout`）や他の画面に document の `keydown` の処理を追加する変更（解答画面のショートカットと衝突しうる。現状は `AppLayout` のメニューを閉じる `Escape` だけ）

## Architecture

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph App[src app]
        Routes[routes.tsx APP_ROUTES]
    end
    subgraph Quiz[src features quiz]
        StartPage[QuizStartPage]
        PlayPage[QuizPlayPage]
        UI[KeywordRangePicker ChoiceList QuestionStatsBar AnswerFeedback FlagForm SessionSummary]
        Logic[order.ts session.ts stats.ts range.ts flags.ts]
        Api[api.ts]
    end
    subgraph Lib[src lib]
        Tree[keywordTree.ts]
        Paging[pagination.ts]
    end
    subgraph DB[PostgreSQL]
        QTables[answers srs_states question_flags]
        Views[question_stats keyword_stats]
        Rpc[list_quiz_candidates record_answer save_question_flags]
        Private[quiz_private srs_next resolve_question_flags]
        Catalog[catalog tables servable_questions keyword_subtree_ids]
    end
    subgraph Downstream[downstream specs]
        Stats[learning-stats]
        Exchange[question-exchange import RPC]
    end
    Routes --> StartPage
    Routes --> PlayPage
    StartPage --> UI
    PlayPage --> UI
    PlayPage --> Logic
    UI --> Tree
    StartPage --> Api
    PlayPage --> Api
    Api --> Paging
    Api --> Rpc
    Api --> Views
    Rpc --> QTables
    Rpc --> Private
    Rpc --> Catalog
    Views --> QTables
    Views --> Catalog
    Stats --> Views
    Exchange --> Views
    Exchange --> QTables
    Exchange --> Private
```

**Architecture Integration**:

- Selected pattern: クライアント SPA + feature-first。正誤判定・記録・SRS 更新は DB の RPC、出題順とセッション進行は TS の純粋関数
- Domain/feature boundaries: 画面と API は `src/features/quiz`、永続化と集計は migration。階層計算は上流の `src/lib/keywordTree.ts` を再利用する
- Existing patterns preserved: `APP_ROUTES` への行追加、`fetchAllPages`、`api.ts` での `snake_case` → `camelCase` 変換、日本語の `Error`、`*_private` スキーマによる内部関数の隠蔽
- New components rationale: 各コンポーネントは要件の1領域（範囲選択、選択肢、成績、判定後表示、フラグ、終了）に対応する
- Steering compliance: `owner_id` + RLS（`USING` と `WITH CHECK`）、RPC は `SECURITY INVOKER` と `search_path = ''`、複数テーブル更新は RPC の単一トランザクション、件数・集計は DB 側

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
| ------- | ------------------ | ----------------- | ------- |
| Frontend | React 19、React Router 7、TypeScript 5.9 | 範囲選択、解答画面、セッション状態 | 検索パラメータで範囲を保持 |
| UI | Tailwind CSS 4、lucide-react | レイアウト、印のアイコン（`Circle`、`X`、`HelpCircle`） | app-foundation のトークンと共通 class |
| Data | Supabase JS 2、PostgreSQL 17 | テーブル、RLS、RPC、ビュー | `crypto.randomUUID()` で冪等キー |
| Test | Vitest 3、Testing Library、Playwright | 純粋関数、コンポーネント、E2E・RLS・SQL 関数 | ローカル Supabase、直列 |

## File Structure Plan

### Directory Structure

```text
supabase/migrations/
├── 20261105000000_quiz_schema.sql        # quiz_private スキーマ、複合型、answers・srs_states・question_flags、制約、index、RLS、guard_direct_write
├── 20261105000100_quiz_views.sql         # question_stats、keyword_stats、権限
└── 20261105000200_quiz_functions.sql     # srs_next、resolve_question_flags、record_answer、save_question_flags、list_quiz_candidates、権限（ビューを参照するため後に適用）
src/features/quiz/
├── types.ts                              # AnswerKind、QuestionStats、QuizCandidate、QuizQuestion、AnswerResult
├── flags.ts                              # QUESTION_FLAGS、QuestionFlagId、QuestionFlagStatus、CHECKBOX_FLAG_IDS、normalizeComment（下流が参照）
├── flags.test.ts
├── order.ts                              # compareCandidates、pickNextCandidate、countCandidates（出題順、純粋関数）
├── order.test.ts
├── session.ts                            # sessionReducer（解答済み集合、判定・記録状態、成績、集計）
├── session.test.ts
├── stats.ts                              # applyAnswerToStats、formatCorrectRate、formatRetention（表示用の純粋関数）
├── stats.test.ts
├── range.ts                              # QuizRange と URL 検索パラメータの相互変換
├── range.test.ts
├── api.ts                                # Supabase 呼び出し、行変換、日本語エラー
├── api.test.ts                           # 行変換とエラー変換
├── QuizStartPage.tsx                     # 科目選択、範囲選択、件数表示、開始
├── QuizPlayPage.tsx                      # 出題・解答・記録・次へ・終了のオーケストレーション
├── KeywordRangePicker.tsx                # 科目のキーワード木から範囲を1つ選ぶ
├── ChoiceList.tsx                        # 選択肢（選択領域と「？」エリア）、「わからない」、判定後の表示、choiceDisplayState
├── QuestionStatsBar.tsx                  # 出題中の問題の正答数・出題数・正答率
├── AnswerFeedback.tsx                    # 問題の解説、紐づくキーワードの階層パス
├── FlagForm.tsx                          # フラグのチェックボックス、自由入力、自動保存の状態表示
├── flagAutosave.ts                       # フラグの自動保存キュー（直列化・最新値への集約・flush）
└── SessionSummary.tsx                    # 終了表示（解答数・正答数）
e2e/
├── quiz.spec.ts                          # 範囲選択から解答・判定表示・フラグ・終了までの経路、レスポンシブ
└── quiz-db.spec.ts                       # RLS、直接書き込みの拒否、冪等性、SRS 計算、集計ビュー、フラグ解消関数の権限
```

単体テスト `flagAutosave.test.ts` は `flagAutosave.ts` の隣に置く。コンポーネントテスト（`ChoiceList.test.tsx`、`FlagForm.test.tsx`、`QuestionStatsBar.test.tsx`）は各コンポーネントの隣に置く。

### Modified Files

- `src/app/routes.tsx` — `quiz`（nav: 「出題」、`group: 'learn'`、`icon: GraduationCap`、`order: 1`）と `quiz/play`（nav なし）の2行を追加する
- 2026-11-05 の要件変更（4.3、5.9、7.2、7.4、7.5、7.9、7.10）で変更するファイル（DB・RPC の変更なし）:
  - `src/features/quiz/ChoiceList.tsx` — 判定後は「？」エリアを描画せず、同じ位置に ○／× の印の列を置く（4.3、5.9）
  - `src/features/quiz/FlagForm.tsx` — 保存ボタンを廃止し、チェックの変更と自由入力の blur で自動保存を要求する（7.2、7.4〜7.6、7.9、7.10）
  - `src/features/quiz/flagAutosave.ts`（新規）— 自動保存キュー
  - `src/features/quiz/QuizPlayPage.tsx` — 問題ごとに自動保存キューを持ち、「次へ」「終了」の前に `flush` する
  - `src/features/quiz/ChoiceList.test.tsx`、`FlagForm.test.tsx`、`QuizPlayPage.test.tsx`、`flagAutosave.test.ts`（新規）、`e2e/quiz.spec.ts` — テストの更新
- 2026-11-07 の要件変更（5.10、5.11）で変更するファイル（DB・RPC・共通レイアウトの変更なし）:
  - `src/features/quiz/QuizPlayPage.tsx` — 判定後の「次へ」を画面右下に固定し、判定中は末尾にスペーサーを置く（5.10、5.11）
  - `src/features/quiz/QuizPlayPage.test.tsx`、`e2e/quiz.spec.ts` — テストの追加
- 2026-11-17 の要件変更（4.3、5.10、5.11、Requirement 11）で変更するファイル（DB・RPC・共通レイアウトの変更なし）:
  - `src/features/quiz/handedness.ts`（新規）— 型 `Handedness`、初期値 `DEFAULT_HANDEDNESS`、表示名
  - `src/features/quiz/HandednessToggle.tsx`（新規）— 解答画面の見出し行に置く「右手用／左手用」の切り替え
  - `src/features/quiz/ChoiceList.tsx` — prop `side` を受け取り、「？」エリアと `MarkCell` の列を左右どちらの端に置くかを切り替える
  - `src/features/quiz/QuizPlayPage.tsx` — 配置の state を持ち、`ChoiceList` と「次へ」の固定位置に渡す
  - `src/features/quiz/HandednessToggle.test.tsx`（新規）、`ChoiceList.test.tsx`、`QuizPlayPage.test.tsx`、`e2e/quiz.spec.ts` — テストの追加
- 2026-11-17 の要件変更（Requirement 12）で変更するファイル（DB・RPC・共通のトークンの変更なし）:
  - `src/features/quiz/QuestionStatsBar.tsx` — prop `outcome` を受け取り、判定後は枠・背景・文字を正誤の色にし、「○ 正解」「× 不正解」を併記する
  - `src/features/quiz/QuizPlayPage.tsx` — `state` から `outcome` を導いて `QuestionStatsBar` に渡す
  - `src/features/quiz/QuestionStatsBar.test.tsx`、`QuizPlayPage.test.tsx`、`e2e/quiz.spec.ts` — テストの追加
- 2026-12-05 の要件変更（Requirement 13）で変更するファイル（DB・RPC・共通レイアウト・`session.ts`・`ChoiceList` の変更なし）:
  - `src/features/quiz/shortcuts.ts`（新規）— キー入力を解答画面の操作に変換する純粋関数 `resolveShortcut` と、一覧に表示するキー割り当ての定数 `SHORTCUT_HELP`
  - `src/features/quiz/useQuizShortcuts.ts`（新規）— document の `keydown` を購読し、`resolveShortcut` の結果を画面のハンドラに渡すフック
  - `src/features/quiz/ShortcutHelpDialog.tsx`（新規）— `?` で開閉するショートカットの一覧（`<dialog>` のモーダル）
  - `src/features/quiz/QuizPlayPage.tsx` — 一覧の開閉の state を持ち、フックに現在の状態とハンドラ（解答・次へ・一覧の開閉）を渡す
  - `src/features/quiz/shortcuts.test.ts`（新規）、`ShortcutHelpDialog.test.tsx`（新規）、`QuizPlayPage.test.tsx`、`e2e/quiz.spec.ts` — テストの追加
- 2026-12-07 の要件変更（Requirement 14）で変更するファイル（DB・RPC・`api.ts`・`session.ts`・`ChoiceList`・`shortcuts.ts` の変更なし）:
  - `src/features/quiz/choiceOrder.ts`（新規）— 選択肢の配列を、渡された乱数関数で並べ替えた新しい配列を返す純粋関数 `shuffleChoices`
  - `src/features/quiz/QuizPlayPage.tsx` — 問題を取得したとき、`questionLoaded` を dispatch する前に `choices` を `shuffleChoices(question.choices, Math.random)` に置き換える
  - `src/features/quiz/choiceOrder.test.ts`（新規）、`QuizPlayPage.test.tsx`、`e2e/quiz.spec.ts` — テストの追加と、表示順に依存していた既存テストの修正
- `supabase/seed.sql` — E2E 用に、出題対象・無効・削除の問題と途中ノードへの紐づけを含む科目と、1,050 問・1,200 キーワードの大量データ用科目を追加する（ローカル専用）

## System Flows

### 出題と解答

```mermaid
sequenceDiagram
    participant U as 所有者
    participant P as QuizPlayPage
    participant O as order.ts
    participant A as api.ts
    participant R as record_answer RPC
    P->>A: listQuizCandidates(range)
    A-->>P: QuizCandidate[]（fetchAllPages）
    P->>O: pickNextCandidate(候補, 解答済み集合)
    O-->>P: 次の問題
    P->>A: getQuizQuestion(id)
    A-->>P: 問題、選択肢、紐づくキーワード、成績
    U->>P: 選択領域／「？」エリア／「わからない」
    P-->>U: 正誤・解説・キーワードを即時表示（記録中は次へ不可）
    P->>R: client_answer_id、問題、選択肢、種類
    R-->>P: 正誤、更新後の成績、定着率
    alt 失敗
        P-->>U: 記録失敗と再試行（同じ client_answer_id で再送）
    end
    P->>A: listOpenFlags(id)
    U->>P: 次へ
```

- 正誤はクライアントが読み込んだ選択肢の `isCorrect` で即時に表示し、`record_answer` が DB 上で同じ判定を行う。両者が食い違った場合は RPC の結果（`isCorrect`、`correctChoiceId`）で表示を置き換える（3.1、5.1〜5.3）。
- 記録が成功するまで、選択肢は操作不可（判定後の状態）で、「次へ」は `disabled` にする（3.5、5.8）。
- 記録成功後に未解消フラグを取得して `FlagForm` の初期値にする（7.3、7.7）。

### 問題フラグの状態

```mermaid
stateDiagram-v2
    [*] --> open: チェック・空白以外のコメントの自動保存、または「？」エリアの解答
    open --> [*]: チェックを外す・コメントを空白にして自動保存（行を削除）
    open --> resolved: 取込で問題を修正（resolve_question_flags）
    resolved --> resolved: 変更しない（履歴）
```

### フラグの解消（下流からの呼び出し）

```mermaid
sequenceDiagram
    participant X as question-exchange 取込 RPC
    participant F as quiz_private.resolve_question_flags
    participant T as question_flags
    X->>X: 問題を更新（同じトランザクション）
    X->>F: 修正した問題 ID の配列
    F->>T: open を resolved、resolved_at = now()
    F-->>X: 解消した件数
    Note over X,T: 取込が例外で失敗すると、解消も含めてロールバックされる
```

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
| ------------- | --------- | ------------ | ------------ | ------- |
| 1.1 | 科目一覧 | QuizStartPage、api.ts | `listQuizSubjects` | — |
| 1.2 | キーワード木で範囲選択 | KeywordRangePicker、keywordTree.ts | `listSubjectKeywords`、`buildKeywordTree` | — |
| 1.3 | 部分木に紐づく問題 | list_quiz_candidates | `keyword_subtree_ids` | 出題と解答 |
| 1.4 | 科目全体 | list_quiz_candidates | `p_keyword_id = null` | 出題と解答 |
| 1.5 | 開始前の件数 | QuizStartPage、order.ts | `countCandidates` | — |
| 1.6 | 0件で開始不可 | QuizStartPage | — | — |
| 1.7 | 開始で最初の問題 | QuizStartPage、QuizPlayPage、range.ts | `toRangeParams` | 出題と解答 |
| 1.8 | 無効・削除を除外 | list_quiz_candidates | `servable_questions` | — |
| 1.9 | モバイルで横スクロールなし | QuizStartPage、KeywordRangePicker | `min-w-0` | — |
| 2.1 | 未出題が先 | order.ts | `compareCandidates` | 出題と解答 |
| 2.2 | 定着率の低い順 | order.ts、question_stats | `retention` | 出題と解答 |
| 2.3 | 決定的な順序 | order.ts | 同値時の `lastAnsweredAt`、`questionId` | — |
| 2.4 | 直前の結果を反映 | session.ts、order.ts | `recordSucceeded` | 出題と解答 |
| 2.5 | 1回ずつで終了 | session.ts、SessionSummary | `answeredIds`、`summary` | — |
| 2.6 | 定着率の公開 | question_stats | `retention` | — |
| 2.7 | 未出題は値なし | question_stats、stats.ts | `retention is null`、`formatRetention` | — |
| 3.1 | 判定・履歴・SRS 更新 | record_answer、srs_next | `recordAnswer` | 出題と解答 |
| 3.2 | 一体の更新 | record_answer、guard_direct_write | 単一トランザクション | 出題と解答 |
| 3.3 | 記録失敗の表示 | QuizPlayPage、session.ts | `recordStatus = 'failed'` | 出題と解答 |
| 3.4 | 再試行で1回だけ | record_answer、answers | `client_answer_id` | 出題と解答 |
| 3.5 | 記録中の操作抑止 | QuizPlayPage、ChoiceList、session.ts | `recordStatus = 'saving'` | 出題と解答 |
| 3.6 | 所有者限定 | quiz_schema（RLS） | ポリシー | — |
| 3.7 | 履歴の保持 | quiz_schema | FK `on delete restrict`、上流の論理削除 | — |
| 4.1 | 固定の「わからない」 | ChoiceList | — | — |
| 4.2 | わからないの記録 | record_answer、srs_next | `answer_kind = 'unknown'`、評価 `blackout` | — |
| 4.3 | 判定前だけの「？」エリア | ChoiceList | `judged` で描画を切り替え | — |
| 4.4 | ？の記録と guessable | record_answer | `answer_kind = 'guess'` | — |
| 4.5 | ？は SRS 不変 | record_answer | — | — |
| 4.6 | 操作領域と境界 | ChoiceList | `.tap-target`、境界線と間隔 | — |
| 4.7 | わからないに「？」なし | ChoiceList | — | — |
| 5.1 | 選択と正誤の同時表示 | ChoiceList | `.choice-selected`、`.mark-*` | — |
| 5.2 | 正解時 | ChoiceList | `choiceDisplayState` | — |
| 5.3 | 誤答時 | ChoiceList | `choiceDisplayState` | — |
| 5.4 | 共通色と印 | ChoiceList | `--c-correct`、`--c-incorrect`、○／× | — |
| 5.5 | 解説の表示 | AnswerFeedback、ChoiceList | — | — |
| 5.6 | キーワードの階層パス | AnswerFeedback、keywordTree.ts | `keywordPath` | — |
| 5.7 | 判定前は非表示 | ChoiceList、AnswerFeedback | `phase = 'answering'` | — |
| 5.8 | 判定後の再選択不可と次へ | ChoiceList、QuizPlayPage | `phase = 'judged'` | — |
| 5.9 | 判定後の「？」位置の ○／× | ChoiceList | `choiceDisplayState`、`MarkCell` | — |
| 5.10 | 判定後の「次へ」を画面右下に固定表示 | QuizPlayPage | `NEXT_DOCK` の class（`position: fixed`） | — |
| 5.11 | 固定した「次へ」が内容と下部導線に重ならない | QuizPlayPage | 判定中の末尾スペーサー、モバイルの下部導線分のオフセット | — |
| 6.1 | 解答中の成績 | QuestionStatsBar、question_stats | `QuestionStats` | — |
| 6.2 | 判定後の即時反映 | stats.ts、session.ts、record_answer | `applyAnswerToStats`、返り値 | 出題と解答 |
| 6.3 | 0件は「未出題」 | stats.ts | `formatCorrectRate` | — |
| 6.4 | 3種類を数える | question_stats、stats.ts | `answers` の全種類 | — |
| 7.1 | フラグの入力欄 | FlagForm、flags.ts | `QUESTION_FLAGS` | — |
| 7.2 | チェックで即時記録 | FlagForm、flagAutosave.ts、save_question_flags | `onChangeFlags`、`FlagSaver.setFlags` | — |
| 7.3 | 重複なしと選択済み表示 | save_question_flags、FlagForm | 部分 unique index、`listOpenFlags` | — |
| 7.4 | チェックを外すと即時に外す | FlagForm、flagAutosave.ts、save_question_flags | 未解消行の削除 | フラグの状態 |
| 7.5 | blur で変更時だけコメントを記録 | FlagForm、flagAutosave.ts、flags.ts | `onCommitComment`、`normalizeComment`、保存済みとの比較 | — |
| 7.6 | 保存失敗と再試行 | FlagForm、flagAutosave.ts、QuizPlayPage | `status = 'failed'`、`retry`、`flush` | — |
| 7.7 | ？で選択済み | FlagForm、record_answer | `listOpenFlags` | 出題と解答 |
| 7.8 | 所有者限定 | quiz_schema（RLS） | ポリシー | — |
| 7.9 | 空白の blur でコメントを外す | FlagForm、flagAutosave.ts、save_question_flags | `p_comment = null` で未解消の `comment` 行を削除 | フラグの状態 |
| 7.10 | 保存ボタンなし | FlagForm | submit を持たない | — |
| 8.1 | 取込で解消 | resolve_question_flags | 内部 SQL 関数 | フラグの解消 |
| 8.2 | 解消済みを保持 | question_flags | `status = 'resolved'` | フラグの状態 |
| 8.3 | 失敗時は不変 | resolve_question_flags | 呼び出し元トランザクション | フラグの解消 |
| 8.4 | 直接実行を拒否 | quiz_private スキーマ、guard_direct_write | PostgREST 非公開 | — |
| 8.5 | 状態の判別 | question_flags、flags.ts | `status`、`resolved_at`、`QuestionFlagStatus` | — |
| 9.1 | 問題ごとの集計 | question_stats | ビュー | — |
| 9.2 | キーワードごとの集計 | keyword_stats | ビュー、`keyword_subtree_ids` | — |
| 9.3 | 問題を1回だけ数える | keyword_stats | `distinct question_id` | — |
| 9.4 | 無効・削除を除外 | question_stats、keyword_stats | `servable_questions` | — |
| 9.5 | 0件の値 | question_stats、keyword_stats | `coalesce`、`nullif` | — |
| 9.6 | 所有者限定 | ビュー（`security_invoker`） | RLS | — |
| 9.7 | 1,000件超で欠落なし | ビュー、list_quiz_candidates、api.ts | 一意キー順、`fetchAllPages` | — |
| 10.1 | 学習区分と保護 | routes.tsx | `AppRoute.nav.group = 'learn'` | — |
| 10.2 | モバイル・PC | QuizPlayPage、ChoiceList | 1列レイアウト | — |
| 10.3 | キーボードとフォーカス | 全 UI | `.focus-ring` | — |
| 10.4 | 両テーマのコントラスト | ChoiceList | テーマトークン | — |
| 10.5 | 取得失敗と再試行 | QuizStartPage、QuizPlayPage、api.ts | `toQuizErrorMessage` | — |
| 10.6 | 終了で範囲選択へ | QuizPlayPage、range.ts | `toRangeParams` | — |
| 11.1 | 解答画面に配置の切り替えを表示 | HandednessToggle、QuizPlayPage | `HandednessToggle` の props | — |
| 11.2 | 解答画面を開いたときは右手用 | QuizPlayPage | `useState(DEFAULT_HANDEDNESS)` | — |
| 11.3 | 右手用: 「？」・○×は右端、次へは右下 | ChoiceList、QuizPlayPage | `side = 'right'`、`nextDockClass('right')` | — |
| 11.4 | 左手用: 「？」・○×は左端、次へは左下 | ChoiceList、QuizPlayPage | `side = 'left'`、`nextDockClass('left')` | — |
| 11.5 | 切り替えを即時反映し、解答状態・フラグ・成績を変えない | QuizPlayPage | 配置は `sessionReducer` の外の独立した state | — |
| 11.6 | 次の問題以降にも適用 | QuizPlayPage | state はページ単位で、問題の切り替えで初期化しない | — |
| 11.7 | 終了後・再読み込み後は保持しない | QuizPlayPage | 永続化しない（URL・ストレージ・DB に書かない） | — |
| 11.8 | 切り替えは 44px 以上、キーボード操作可、現在の配置がわかる | HandednessToggle | `tap-target`、`focus-ring`、`aria-pressed` | — |
| 11.9 | 左下でも内容と下部導線を隠さない | QuizPlayPage | 既存のスペーサーと同じ `bottom` のオフセット | — |
| 12.1 | 正解なら成績表示を正解の色 | QuestionStatsBar、QuizPlayPage | `outcome = 'correct'` → `mark-correct` と `border-correct` | — |
| 12.2 | 不正解なら成績表示を不正解の色 | QuestionStatsBar、QuizPlayPage | `outcome = 'incorrect'` → `mark-incorrect` と `border-incorrect` | — |
| 12.3 | 「わからない」は不正解、「？」は判定どおり | QuizPlayPage | `deriveOutcome`: `choiceId === null` は不正解、それ以外は `choiceId === correctChoiceId` | — |
| 12.4 | 「○ 正解」「× 不正解」を併記 | QuestionStatsBar | 正誤の文字の span | — |
| 12.5 | 判定前は通常の表示 | QuizPlayPage | `phase !== 'judged'` で `outcome = null` | — |
| 12.6 | 次の問題では通常の表示 | QuizPlayPage | `next` で `phase` が `loading`→`answering` になり `null` | — |
| 12.7 | 選択肢と同じ基盤の正誤色、両テーマで判別可 | QuestionStatsBar | 既存の `mark-correct`／`mark-incorrect` と `--c-correct`／`--c-incorrect` | — |
| 12.8 | 大きさ・位置を変えない | QuestionStatsBar | 枠・余白は常に同じ幅で描き（通常時は透明の枠）、正誤の文字の領域は常に幅を確保する | — |
| 12.9 | 配置にかかわらず同じ色分け | QuestionStatsBar | `side` を受け取らない | — |
| 13.1 | `1`〜`9` で n 番目を通常の解答 | shortcuts.ts、QuizPlayPage | `code` が `Digit1`〜`Digit9`／`Numpad1`〜`Numpad9` かつ `Shift` なし → `{ type: 'answer', kind: 'normal', index }`。`current.choices[index - 1]`（`ChoiceList` の表示順と同じ配列）で `answer` | — |
| 13.2 | `Shift`+`1`〜`9` で「？」エリアの解答 | shortcuts.ts、QuizPlayPage | `code` が `Digit1`〜`Digit9` かつ `Shift` あり → `kind: 'guess'` | — |
| 13.3 | 配列によらずキーの位置で判定 | shortcuts.ts | 数字は `event.key` ではなく `event.code` で判定する | — |
| 13.4 | `0` で「わからない」 | shortcuts.ts、QuizPlayPage | `Digit0`／`Numpad0` かつ `Shift` なし → `{ type: 'unknown' }` → `answer('unknown', null)` | — |
| 13.5 | 対応する選択肢がなければ何もしない | shortcuts.ts | `index > choiceCount` なら `null`（既定の動作も止めない） | — |
| 13.6 | 判定後に `Enter`／`N` で次へ | shortcuts.ts、QuizPlayPage | `phase = 'judged'` で `key` が `Enter`／`n`／`N` → `{ type: 'next' }` → 「次へ」ボタンと同じ `leaveAfterFlush(() => dispatch({ type: 'next' }))` | — |
| 13.7 | 操作できる要素にフォーカスがあれば `Enter` はその要素の操作 | shortcuts.ts、useQuizShortcuts | `target.interactive` が真なら `Enter` は `null` | — |
| 13.8 | 判定後は数字キーで解答しない | shortcuts.ts | 数字は `phase = 'answering'` のときだけ解決する（`sessionReducer` の `answered` も同じ条件で無視する） | — |
| 13.9 | `?` で一覧、`?`／`Esc` で閉じる | shortcuts.ts、ShortcutHelpDialog、QuizPlayPage | `key === '?'` → `toggleHelp`。一覧の表示中の `Escape` → `closeHelp` | — |
| 13.10 | 一覧の表示中は閉じる操作以外を受け付けない | shortcuts.ts | `helpOpen` が真なら `?`／`Escape` 以外は `null` | — |
| 13.11 | 閉じたら元の位置にフォーカスを戻す | ShortcutHelpDialog | 開いたときの `document.activeElement` を保持し、閉じたときに `focus()` | — |
| 13.12 | 入力欄・変換中・`Ctrl`/`Alt`/`Meta` では無効 | shortcuts.ts、useQuizShortcuts | `target.editable`、`isComposing`（または `keyCode === 229`）、`ctrlKey`／`altKey`／`metaKey` のいずれかで `null`。`null` のときは `preventDefault` しない | — |
| 13.13 | 記録完了までの二重解答・次への禁止 | QuizPlayPage | 次へは `recordStatus === 'saved'` のときだけ（ボタンの `disabled` と同じ条件）、`leaving` で二重を無視。`sessionReducer` の既存の条件（3.5）も効く。自動リピート（`event.repeat`）は無視する | — |
| 13.14 | 配置・幅によらず同じキー | shortcuts.ts | `resolveShortcut` は配置と幅を受け取らない | — |
| 13.15 | 問題を表示していない間は解答・次へを受け付けない | shortcuts.ts | `phase` が `answering`／`judged` 以外（`loading`／`error`／`finished`）では `?` 以外を `null` | — |
| 14.1 | 表示するたびに選択肢の順を一様な無作為で決める | choiceOrder.ts、QuizPlayPage | 取得した問題ごとに `shuffleChoices(choices, Math.random)`（Fisher–Yates）。「わからない」は `choices` に含まれない | — |
| 14.2 | 再出題でも改めて決める | QuizPlayPage | 並べ替えは `getQuizQuestion` の結果を受け取るたびに行い、前回の順を保持しない。セッションをまたいでも保存しない | — |
| 14.3 | 表示中は順を変えない | QuizPlayPage、session.ts | 並べ替えは `questionLoaded` の前の1回だけ。`state.current` は次の `questionLoaded` まで置き換わらない（判定・記録の再試行・フラグ・配置・一覧の開閉は `current` を変えない） | — |
| 14.4 | 「わからない」は常に末尾 | ChoiceList | 既存のまま、`choices` の後に固定で描画する（4.1） | — |
| 14.5 | 数字キーは表示順に対応 | QuizPlayPage、shortcuts.ts | ショートカットは `current.choices[index - 1]` を使い、`ChoiceList` も同じ `current.choices` を描画する | — |
| 14.6 | 判定と記録は選んだ選択肢そのもの | session.ts、api.ts | `answered` は `choiceId` と `isCorrect` で判定し、`record_answer` には `choiceId` を送る（位置を使わない） | — |
| 14.7 | 登録された順序を変えない | choiceOrder.ts、api.ts | `shuffleChoices` は入力を変更せず新しい配列を返す。DB への書き込みはない | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
| ----------- | -------------- | -------- | -------------- | ------------------ | ----------- |
| quiz_schema migration | DB | テーブル、制約、RLS、直接書き込みの拒否 | 3.2, 3.6, 3.7, 7.3, 7.8, 8.2, 8.5 | catalog テーブル (P0) | State |
| quiz_functions migration | DB | SRS 計算、記録、フラグ保存・解消、候補取得 | 1.3, 1.4, 1.8, 3.1, 3.2, 3.4, 4.2, 4.4, 4.5, 7.2–7.5, 8.1, 8.3, 8.4 | quiz_schema (P0)、`servable_questions` (P0)、`keyword_subtree_ids` (P0) | API |
| quiz_views migration | DB | 集計と定着率 | 2.6, 2.7, 6.1, 6.4, 9.1–9.7 | quiz_schema (P0)、`servable_questions` (P0) | State |
| types.ts | quiz | ドメイン型 | 3.1, 6.1 | catalog types (P1) | — |
| flags.ts | quiz | フラグ識別子と表示名 | 7.1, 7.5, 8.5 | — | Service |
| order.ts | quiz | 出題順 | 1.5, 2.1–2.4 | types.ts (P0) | Service |
| session.ts | quiz | セッション進行 | 2.4, 2.5, 3.3, 3.5, 5.7, 5.8, 6.2 | order.ts (P0)、stats.ts (P0) | State |
| stats.ts | quiz | 成績の表示値 | 2.7, 6.2–6.4 | — | Service |
| range.ts | quiz | 範囲の URL 表現 | 1.7, 10.6 | — | Service |
| api.ts | quiz | DB 呼び出しと変換 | 1.1–1.4, 3.1, 3.4, 7.2–7.6, 9.7, 10.5 | supabase (P0)、pagination (P0) | Service |
| QuizStartPage / KeywordRangePicker | quiz UI | 範囲選択と開始 | 1.1–1.7, 1.9, 10.5 | api.ts (P0)、keywordTree.ts (P0) | — |
| QuizPlayPage | quiz UI | 出題のオーケストレーション | 1.7, 2.4, 2.5, 3.3, 3.5, 5.8, 5.10, 5.11, 10.2, 10.5, 10.6 | session.ts (P0)、api.ts (P0) | State |
| ChoiceList | quiz UI | 選択肢・「？」・わからない・正誤表示 | 4.1, 4.3, 4.6, 4.7, 5.1–5.5, 5.7–5.9, 10.3, 10.4 | 共通 class (P0) | — |
| QuestionStatsBar | quiz UI | 成績表示 | 6.1–6.3 | stats.ts (P0) | — |
| AnswerFeedback | quiz UI | 解説・階層パス | 5.5–5.7 | keywordTree.ts (P0) | — |
| FlagForm | quiz UI | フラグ入力と自動保存の状態表示 | 7.1–7.7, 7.9, 7.10 | flags.ts (P0)、flagAutosave.ts (P0) | State |
| flagAutosave.ts | quiz | 自動保存の直列化と集約 | 7.2, 7.4–7.6, 7.9 | api.ts (P0) | Service |
| SessionSummary | quiz UI | 終了表示 | 2.5 | — | — |
| routes.tsx（変更） | app | 導線と保護 | 10.1 | APP_ROUTES (P0) | — |
| shortcuts.ts | quiz | キー入力の解釈とキー割り当ての一覧 | 13.1–13.10, 13.12, 13.14, 13.15 | — | Service |
| useQuizShortcuts.ts | quiz UI | document の `keydown` の購読 | 13.7, 13.12 | shortcuts.ts (P0) | — |
| ShortcutHelpDialog | quiz UI | ショートカットの一覧 | 13.9, 13.11 | shortcuts.ts (P0) | — |
| choiceOrder.ts | quiz | 選択肢の表示順の無作為化 | 14.1, 14.7 | — | Service |

### DB

#### quiz_schema migration

##### Responsibilities & Constraints

- 全テーブルに `owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade` を持たせ、RLS を有効化する。ポリシーは `for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))`（3.6、7.8）。
- RPC は `SECURITY INVOKER` のため、`authenticated` にテーブルの `select`、`insert`、`update`、`delete` を付与する。そのうえで、PostgREST からの直接書き込み（解答履歴・SRS 状態・フラグの改ざん）を防ぐため、3テーブルに `before insert or update or delete` のトリガー `quiz_private.guard_direct_write()` を置く。トリガーは `current_setting('quiz.write_via_rpc', true)` が `'on'` でなければ例外 `direct_write_forbidden` を出す。本 spec の書き込み関数と、`resolve_question_flags` は先頭で `perform set_config('quiz.write_via_rpc', 'on', true)`（トランザクション内のみ有効）を実行する（3.2）。この GUC 名と値はローカル seed 用途に限って許可する契約であり（learning-stats の seed が解答履歴の挿入に依存する）、名称を変更する場合は learning-stats の seed の更新が必要になる。
- `question_flags` の未解消の一意性は部分 unique index `(question_id, flag) where status = 'open'`（7.3）。解消済みの行の `update`／`delete` は、トリガーで `resolved_flag_immutable` として拒否する（8.2）。
- 問題・選択肢への外部キーは `on delete restrict`。上流は問題・選択肢を物理削除しないため、無効化・削除の後も履歴は残る（3.7）。
- `quiz_private` スキーマを作成し、`authenticated` に `usage` を付与し、`anon` と `public` には与えない。`supabase/config.toml` の `[api] schemas` には追加しない（8.4）。
- 複合型 `public.srs_input`、`public.quiz_candidate`、`public.answer_result` を定義する（列は下記）。

#### quiz_functions migration

すべて `set search_path = ''`、スキーマ修飾付き、`security invoker`。`public` の RPC は `authenticated` に `execute` を付与し、`anon` と `public` から取り消す。

| 関数 | Request | Response | Errors（例外メッセージ） |
| ------ | --------- | ---------- | -------------------------- |
| `public.list_quiz_candidates(p_subject_id uuid, p_keyword_id uuid)` | `p_keyword_id` が null なら科目全体 | `setof public.quiz_candidate`（`question_id uuid, created_at timestamptz, attempt_count integer, correct_count integer, correct_rate double precision, retention double precision, last_answered_at timestamptz`） | — |
| `public.record_answer(p_client_answer_id uuid, p_question_id uuid, p_choice_id uuid, p_kind text)` | `p_kind` は `normal`／`guess`／`unknown`。`unknown` は `p_choice_id` が null | `public.answer_result`（`answer_id uuid, is_correct boolean, correct_choice_id uuid, attempt_count integer, correct_count integer, correct_rate double precision, retention double precision, last_answered_at timestamptz, already_recorded boolean`） | `question_not_servable`、`choice_not_in_question`、`invalid_answer_kind` |
| `public.save_question_flags(p_question_id uuid, p_flags text[], p_comment text)` | `p_flags` はチェック済みの識別子（`comment` を含めない） | `void` | `question_not_found`、`invalid_flag` |
| `quiz_private.srs_next(p_state public.srs_input, p_grade text, p_elapsed_days double precision)` | 状態は null 可（初回） | `public.srs_input` | `invalid_grade` |
| `quiz_private.resolve_question_flags(p_question_ids uuid[])` | 修正した問題の ID | `integer`（解消した件数） | — |

- `public.srs_input` の列: `stability_days double precision, ease double precision, review_count integer, lapse_count integer`。
- `list_quiz_candidates`（`language sql stable`）: `servable_questions` のうち `subject_id = p_subject_id`。`p_keyword_id` があれば `exists (select 1 from public.question_keywords qk where qk.question_id = q.id and qk.keyword_id in (select public.keyword_subtree_ids(p_keyword_id)))`。`question_stats` と結合し、`order by created_at, question_id` で返す（1.3、1.4、1.8、9.7）。
- `record_answer`（`language plpgsql`、3.1、3.2、3.4、4.2、4.4、4.5）:
  1. `answers` に `(owner_id, client_answer_id)` の行があれば、その行と現在の `question_stats` から `already_recorded = true` の結果を返し、何も変更しない
  2. 問題が `servable_questions` にあることを確認する（なければ `question_not_servable`）
  3. `normal`／`guess` は `choices` の `id = p_choice_id and question_id = p_question_id and removed_at is null` を確認し（なければ `choice_not_in_question`）、その `is_correct` を採る。`unknown` は `p_choice_id` が null であることを確認し、`is_correct = false` とする。それ以外の種類は `invalid_answer_kind`
  4. `answers` に挿入する（`choice_id`、`answer_kind`、`is_correct`、`client_answer_id`、`answered_at = now()`）
  5. `normal` は評価 `good`（正解）／`again`（誤答）、`unknown` は `blackout` とし、`srs_states` の行を `for update` で読み、経過日数（`now() - last_reviewed_at`、初回は 0）とともに `quiz_private.srs_next` を呼び、結果を upsert して `last_reviewed_at = now()`、`updated_at = now()` にする。`guess` は `srs_states` を変更しない
  6. `guess` は `question_flags` に `(question_id, 'guessable', 'open')` を `on conflict do nothing` で挿入する
  7. 更新後の `question_stats` の行と、正解の選択肢 ID を返す
- 同じ `client_answer_id` の同時実行で unique 違反（`23505`）が起きた場合は、それを捕捉して手順1と同じ結果を返す。
- `save_question_flags`（`language plpgsql`、7.2〜7.5）: 問題が所有者の未削除の問題であることを確認する（なければ `question_not_found`。無効の問題も可）。`p_flags` の各値が `guessable`、`low_value`、`needs_explanation`、`defective` のいずれかでなければ `invalid_flag`。未解消のチェック型フラグのうち `p_flags` にない行を削除し、ない識別子を挿入する。`btrim(p_comment)` が空なら未解消の `comment` 行を削除し、空でなければ未解消の `comment` 行の `note` を更新するか挿入する。
- `srs_next`（`language plpgsql immutable`。不正な評価で `invalid_grade` を raise するため）の規則。状態が null のときは `stability_days = null`、`ease = 2.5`、回数 0 とみなす:

| 評価 | `stability_days` | `ease` | `review_count` | `lapse_count` |
| ------ | ------------------ | -------- | ---------------- | --------------- |
| `good` | null なら `1.0`。`p_elapsed_days >= stability_days * 0.5` なら `stability_days * ease`、そうでなければ据え置き | `least(3.0, ease + 0.05)` | +1 | 据え置き |
| `again` | `greatest(0.2, coalesce(stability_days, 0.4) * 0.5)` | `greatest(1.3, ease - 0.2)` | +1 | +1 |
| `blackout` | `0.2` | `greatest(1.3, ease - 0.3)` | +1 | +1 |

- `resolve_question_flags`（`language plpgsql volatile`、8.1〜8.4）: `quiz.write_via_rpc` を `on` にしてから、`update public.question_flags set status = 'resolved', resolved_at = now() where question_id = any(p_question_ids) and status = 'open'` を実行し、更新件数を返す。RLS により呼び出し元の所有者の行だけが対象になる。呼び出し元のトランザクションに参加するため、取込が失敗すればロールバックされる（8.3）。`execute` は `authenticated` に付与し（`SECURITY INVOKER` の取込 RPC から呼ぶため）、`anon` と `public` から取り消す。`quiz_private` は PostgREST が公開しないため、クライアントからは直接呼べない（8.4）。
- `srs_next` と `guard_direct_write` も `quiz_private` に置き、`srs_next` の `execute` は `authenticated` に付与する（`record_answer` から呼ぶため）。

#### quiz_views migration

両ビューとも `with (security_invoker = true)` とし、`authenticated` に `select` を付与する。基になるテーブルの RLS により所有者の行だけを返す（9.6）。

`public.question_stats`（2.6、2.7、6.1、6.4、9.1、9.4、9.5）:

| 列 | 型 | 意味 |
| ---- | ---- | ------ |
| `question_id` | `uuid` | `servable_questions.id`（一意） |
| `subject_id` | `uuid` | 問題の科目 |
| `attempt_count` | `integer` | 出題数。`answers` の全種類（`normal`、`guess`、`unknown`）の件数。0 以上 |
| `correct_count` | `integer` | 正答数。`is_correct` が真の件数（`unknown` は常に誤答） |
| `correct_rate` | `double precision null` | `correct_count / attempt_count`。出題数 0 は null |
| `last_answered_at` | `timestamptz null` | 最後の解答日時 |
| `review_count` | `integer` | SRS に反映した回数（`normal` と `unknown`）。状態なしは 0 |
| `retention` | `double precision null` | 定着率（0〜1）。下記の式。SRS 状態がない（未出題、または「？」エリアの解答のみ）場合は null |

- 定着率の式: `power(0.9, greatest(0, extract(epoch from (now() - s.last_reviewed_at)) / 86400.0) / s.stability_days)`。経過日数が安定度と等しいとき 0.9 になる。値は参照した時刻で変わり、保存しない。

`public.keyword_stats`（9.2〜9.5）:

| 列 | 型 | 意味 |
| ---- | ---- | ------ |
| `keyword_id` | `uuid` | `keywords.id`（一意） |
| `subject_id` | `uuid` | キーワードの科目 |
| `question_count` | `integer` | 部分木に紐づく出題対象の問題数（重複なし） |
| `attempt_count` | `integer` | 該当問題の `question_stats.attempt_count` の合計 |
| `correct_count` | `integer` | 該当問題の `question_stats.correct_count` の合計 |
| `correct_rate` | `double precision null` | `correct_count / attempt_count`。出題数 0 は null |

- 定義: 各 `keywords` 行 `k` に対し、`lateral (select distinct qk.question_id from public.question_keywords qk where qk.keyword_id in (select public.keyword_subtree_ids(k.id)))` を `question_stats` と内部結合して集計し、該当なしは `coalesce` で 0 にする。`distinct` により、同じ部分木の複数のキーワードに紐づく問題を1回だけ数える（9.3）。`question_stats` は出題対象だけを含むため、無効・削除の問題は除外される（9.4）。
- 全件取得の順序: `question_stats` は `order by question_id`、`keyword_stats` は `order by keyword_id` で `fetchAllPages` により取得する（9.7）。

### quiz

#### types.ts

```typescript
import type { QuestionKind } from '@/features/catalog/types';

export type AnswerKind = 'normal' | 'guess' | 'unknown';

export type QuestionStats = {
  attemptCount: number;
  correctCount: number;
  correctRate: number | null;     // 出題数 0 は null
  retention: number | null;       // 0〜1、SRS 状態なしは null
  lastAnsweredAt: string | null;
};

export type QuizCandidate = QuestionStats & { questionId: string; createdAt: string };

export type QuizChoice = { id: string; body: string; explanation: string; isCorrect: boolean };

export type QuizQuestion = {
  id: string;
  subjectId: string;
  kind: QuestionKind;
  stem: string;
  explanation: string;
  keywordIds: string[];
  choices: QuizChoice[];          // position 順、removed_at の行は除く
  stats: QuestionStats;
};

export type AnswerResult = QuestionStats & {
  answerId: string;
  isCorrect: boolean;
  correctChoiceId: string;
  alreadyRecorded: boolean;
};
```

#### flags.ts

```typescript
export const QUESTION_FLAGS = [
  { id: 'guessable', label: '知識がなくても推測で解ける', input: 'checkbox' },
  { id: 'low_value', label: '問う価値が低い', input: 'checkbox' },
  { id: 'needs_explanation', label: '解説の内容を追加する', input: 'checkbox' },
  { id: 'defective', label: '問題不備（正解・問題文の誤り、正解が一つに決まらない）', input: 'checkbox' },
  { id: 'comment', label: '疑義の内容（自由入力）', input: 'text' },
] as const;

export type QuestionFlagId = (typeof QUESTION_FLAGS)[number]['id'];
export type CheckboxFlagId = Exclude<QuestionFlagId, 'comment'>;
export type QuestionFlagStatus = 'open' | 'resolved';

export const CHECKBOX_FLAG_IDS: readonly CheckboxFlagId[];
export function normalizeComment(text: string): string | null;  // 前後空白を除いて空なら null
```

- 識別子と表示名は `product.md` の「問題フラグ」と一致させ、DB の check 制約と同じ集合にする（`flags.test.ts` で集合を固定する）（7.1、8.5）。

#### order.ts

```typescript
export function compareCandidates(a: QuizCandidate, b: QuizCandidate): number;
export function pickNextCandidate(
  candidates: readonly QuizCandidate[],
  answeredIds: ReadonlySet<string>,
): QuizCandidate | null;
export function countCandidates(candidates: readonly QuizCandidate[]): { total: number; unseen: number };
```

- 優先順位（2.1〜2.3）: (1) `attemptCount = 0`（未出題）を先に、`createdAt` 昇順、`questionId` 昇順。(2) 出題済みは `retention` 昇順。`retention` が null（「？」エリアの解答のみ）は定着率 0 とみなす。(3) 同値は `lastAnsweredAt` 昇順、`questionId` 昇順。
- `pickNextCandidate` は `answeredIds` を除いた最小の要素を返し、なければ null（2.5）。副作用なし、入力を変更しない。
- `countCandidates` の `unseen` は `attemptCount = 0` の件数（1.5）。

#### session.ts

```typescript
export type SessionPhase = 'loading' | 'answering' | 'judged' | 'finished' | 'error';
export type RecordStatus = 'idle' | 'saving' | 'saved' | 'failed';

export type SessionState = {
  candidates: QuizCandidate[];
  answeredIds: ReadonlySet<string>;
  current: QuizQuestion | null;
  phase: SessionPhase;
  selection: { kind: AnswerKind; choiceId: string | null; clientAnswerId: string } | null;
  correctChoiceId: string | null;         // 判定前は null
  recordStatus: RecordStatus;
  stats: QuestionStats | null;            // 出題中の問題の成績
  summary: { answered: number; correct: number };
};

export type SessionAction =
  | { type: 'candidatesLoaded'; candidates: QuizCandidate[] }
  | { type: 'questionLoaded'; question: QuizQuestion }
  | { type: 'answered'; kind: AnswerKind; choiceId: string | null; clientAnswerId: string }
  | { type: 'recordSucceeded'; result: AnswerResult }
  | { type: 'recordFailed' }
  | { type: 'retryRecord' }
  | { type: 'skipUnservable' }
  | { type: 'next' }
  | { type: 'loadFailed' };

export function createInitialSession(): SessionState;
export function sessionReducer(state: SessionState, action: SessionAction): SessionState;
```

- `answered` は `phase = 'answering'` のときだけ受け付け、`phase = 'judged'`、`recordStatus = 'saving'` にし、読み込み済みの選択肢から `correctChoiceId` を設定し、`stats` を `applyAnswerToStats` で即時更新する（3.5、5.8、6.2）。
- `recordSucceeded` は RPC の値で `stats`、`correctChoiceId`、候補の該当行を置き換え、`answeredIds` に加え、`summary` を更新する（2.4、6.2）。
- `next` は `recordStatus = 'saved'` のときだけ受け付ける。`pickNextCandidate` が null なら `finished`、そうでなければ `loading`（2.5、3.5）。
- `retryRecord` は同じ `clientAnswerId` のまま `saving` に戻す（3.4）。
- `skipUnservable` は現在の問題を解答済みに加え（`summary` は変えない）、`next` と同じ遷移をする（Error Handling 参照）。

#### stats.ts

```typescript
export function applyAnswerToStats(stats: QuestionStats, isCorrect: boolean): QuestionStats;     // 表示用の即時反映
export function formatCorrectRate(stats: Pick<QuestionStats, 'attemptCount' | 'correctRate'>): string; // '未出題' または '67%'
export function formatRetention(retention: number | null, attemptCount: number): string;        // '未出題'／'未評価'／'81%'
```

- `applyAnswerToStats` は `attemptCount` を +1、正解なら `correctCount` を +1 し、`correctRate` を再計算する。種類（`normal`、`guess`、`unknown`）を問わず数える（6.4）。

#### range.ts

```typescript
export type QuizRange = { subjectId: string; keywordId: string | null };
export function toRangeParams(range: QuizRange): URLSearchParams;            // subject、keyword
export function parseRangeParams(params: URLSearchParams): QuizRange | null; // UUID 形式でない値は null
```

- 解答画面の URL は `quiz/play?subject=<id>&keyword=<id>`。終了時は同じ範囲を付けて `quiz` に戻る（1.7、10.6）。

#### api.ts

```typescript
export function listQuizSubjects(): Promise<Subject[]>;                              // deleted_at is null、name 順
export function listSubjectKeywords(subjectId: string): Promise<Keyword[]>;          // fetchAllPages、sort_order, id 順
export function listQuizCandidates(range: QuizRange): Promise<QuizCandidate[]>;      // fetchAllPages
export function getQuizQuestion(id: string): Promise<QuizQuestion | null>;           // 出題対象外は null
export function recordAnswer(input: {
  clientAnswerId: string; questionId: string; choiceId: string | null; kind: AnswerKind;
}): Promise<AnswerResult>;
export function listOpenFlags(questionId: string): Promise<{ flags: CheckboxFlagId[]; comment: string | null }>;
export function saveQuestionFlags(questionId: string, flags: readonly CheckboxFlagId[], comment: string): Promise<void>;
export function toQuizErrorMessage(context: string, error: { code?: string; message: string }): string;
```

- `getQuizQuestion` は `servable_questions`、有効な選択肢（`position` 順）、紐づけ、`question_stats` を `Promise.all` で並列取得する。
- `toQuizErrorMessage`: `question_not_servable` →「この問題は出題対象ではなくなりました」、`choice_not_in_question` →「選択肢が見つかりません。問題を読み込み直してください」、その他 →「{context}に失敗しました: {message}」（3.3、7.6、10.5）。

### quiz UI

#### QuizStartPage / KeywordRangePicker

- URL `quiz`。科目一覧を表示し（1.1）、科目を選ぶと `KeywordRangePicker` で木を表示する。「科目全体」または任意のノードを1つ選ぶ（`role="tree"`、`aria-selected`、矢印キーで移動・展開）（1.2、1.4、10.3）。検索パラメータ `subject`、`keyword` があれば初期選択にする。
- 範囲が決まると `listQuizCandidates` を取得し、`countCandidates` で「出題対象 N 問（未出題 M 問）」を表示する（1.5）。0 件なら「この範囲には出題できる問題がありません」と表示し、開始ボタンを `disabled` にする（1.6）。開始で `quiz/play?…` へ遷移する（1.7）。
- 取得失敗は `role="alert"` と「再試行」（10.5）。各要素は `min-w-0` と折り返しで横スクロールを防ぐ（1.9）。

#### QuizPlayPage

- `parseRangeParams` が null なら `quiz` へ置換遷移する。候補を取得し、`sessionReducer` で進行する（1.7）。
- 選択時に `crypto.randomUUID()` で `clientAnswerId` を作り、`recordAnswer` を呼ぶ。失敗時は判定表示を保ったまま `role="alert"` で「解答を記録できませんでした」と「再試行」を表示する（3.3、3.4）。
- 「終了」ボタンで `quiz?subject=…&keyword=…` へ戻る（10.6）。`finished` で `SessionSummary` を表示する（2.5）。
- 1列のレイアウト（最大幅 `40rem`、中央寄せ）で、モバイルと PC で同じ操作にする。上から `QuestionStatsBar`、問題文、`ChoiceList`、判定後に `AnswerFeedback`、`FlagForm`、「次へ」（10.2）。
- 判定後の「次へ」の固定表示（5.10、5.11、2026-11-07）:
  - 位置: 「次へ」を包む `div` に、判定後（`phase = 'judged'`）だけ `position: fixed` の class を付ける。`sticky` は採らない（`section` の中でしか効かず、内容が短いと右下に来ない。`main` の `flex-1` に依存する）。
  - オフセット: モバイル（`lg` 未満）は `right: 1rem`、`bottom: calc(4rem + env(safe-area-inset-bottom))`。下部導線（`AppLayout` の `fixed bottom-0 z-20 lg:hidden`、高さは `tap-target` の 44px と上ボーダー 4px と区切り線 1px で約 49px、その下に `pb-[env(safe-area-inset-bottom)]`）の上に 15px 前後の間隔を空ける。PC（`lg` 以上）は下部導線がないため `right: 1.5rem`、`bottom: 1.5rem`。Tailwind の任意値 class（例: `fixed right-4 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 lg:right-6 lg:bottom-6`）で書き、共通レイアウトは変更しない。下部導線を表示しない場合（学習区分の導線が0件）もモバイルのオフセットは同じとする（余白が増えるだけで重ならない）。
  - 重なり: 判定中は `section` の末尾に `aria-hidden` の空の `div`（高さ `h-20`、80px）を置く。`main` の下余白（モバイル `pb-24`、PC `pb-4`）と合わせ、最下部までスクロールしたとき最後の内容（`FlagForm` と状態表示）が「次へ」の上端より上に来る（モバイル: 96px + 80px ≥ 64px + 44px + 余白、PC: 16px + 80px ≥ 24px + 44px + 余白）。判定前は「次へ」とスペーサーを描画しない（5.8）。判定直後、解答の記録が終わるまでは「次へ」を非活性にする。
  - 重なり順: `z-10`。ヘッダー（`sticky top-0 z-20`、モバイルのメニューを含む）と下部導線（`z-20`）より下にし、メニューを開いたときに覆わない。確認ダイアログは `<dialog>` のモーダル（top layer）なので影響しない。
  - 見た目と操作: 既存の `BUTTON`（`tap-target` で 44×44px 以上、`focus-ring` の 2px アウトライン）と `bg-primary` の不透明な背景を維持し、固定の親に `overflow` を付けずフォーカスリングを切らない。ライト・ダークとも `--c-primary` と `--c-bg` の組み合わせのまま。
  - フォーカス順: DOM の位置（`FlagForm` の後）は変えず、CSS の配置だけを変える。Tab 順は 10.3 のまま。「終了」ボタンの位置、「次へ」を判定後にだけ出す規則、`leaveAfterFlush` の動作は変えない。

#### ChoiceList

```typescript
export type ChoiceDisplayState = { selected: boolean; mark: 'correct' | 'incorrect' | null };
export function choiceDisplayState(
  choiceId: string | null,                    // null は「わからない」
  selection: { choiceId: string | null } | null,
  correctChoiceId: string | null,             // 判定前は null
): ChoiceDisplayState;
```

- 各選択肢は1行に「選択領域」（本文のボタン、行幅の残り全体）と右端の列を持つ。判定前の右端の列は「？」エリア（独立したボタン、`aria-label="推測で解答: <本文>"`、`HelpCircle` アイコン、最小 44×44px、左側の境界線と 8px 以上の間隔）（4.3、4.6）。
- 判定後は「？」エリアを描画せず、同じ右端の列に `MarkCell`（ボタンではない `span`、最小幅 44px、左側の境界線を維持）を置く。`mark = 'correct'` は ○（`Circle`）と視覚的に隠した「正解」、`'incorrect'` は ×（`X`）と「不正解」、`null` は空の列（幅は保つ）。「わからない」の行は判定前は右端の列を持たず、判定後に選んでいた場合だけ同じ幅の `MarkCell` に × を出す（4.7、5.9）。列の幅を判定前後で揃え、本文の折り返し位置を変えない。
- 末尾に固定の「わからない」ボタンを置き、「？」エリアを持たない（4.1、4.7）。
- 判定後の表示（5.1〜5.4、5.9）: 選んだ選択肢に `.choice-selected`。正解の選択肢に `.mark-correct` と右端の ○。選んだ不正解（「わからない」を含む）に `.mark-incorrect` と右端の ×。それ以外は印なし。選んだ選択肢には視覚的に隠した「選択した解答」を本文側に付ける（現行の本文横の `Marks` は廃止し、印は右端の列に一本化する）。色は `--c-correct`／`--c-incorrect` だけを使い、`--c-warn` を使わない。
- 判定後は各選択肢の枠内に選択肢の解説を表示する（5.5）。判定前は解説・印を描画しない（5.7）。判定後はボタンを `disabled` にする（5.8）。
- 選択（太枠）と正誤（色＋記号）を別の形状で示し、ライト／ダークの判別は app-foundation のトークンに従う（10.4）。

#### 配置の切り替え（Requirement 11、2026-11-17）

- `handedness.ts`:
  ```ts
  export type Handedness = 'right' | 'left';
  export const DEFAULT_HANDEDNESS: Handedness = 'right';
  export const HANDEDNESS_LABELS: Record<Handedness, string> = { right: '右手用', left: '左手用' };
  ```
- `HandednessToggle`（`{ value: Handedness; onChange: (next: Handedness) => void }`）: `role="group"`・`aria-label="操作の配置"` の中に「右手用」「左手用」の2つのボタンを並べ、選択中のボタンに `aria-pressed="true"` と `choice-selected` 相当の見た目を付ける（11.1、11.8）。各ボタンは既存の `BUTTON`（`tap-target`、`focus-ring`）で 44px 以上。テキストで現在の配置がわかるため、色だけに頼らない。
- 置き場所: `QuizPlayPage` の見出し行（「出題」と「終了」の間、`flex-wrap` で 390px 幅でも横スクロールしない）。`phase` が `answering` または `judged` の間だけ表示する（10.2）。
- 状態: `QuizPlayPage` が `useState<Handedness>(DEFAULT_HANDEDNESS)` で持つ。`sessionReducer` には入れない（解答・成績・フラグの状態と独立させ、切り替えでそれらを変えない。11.5）。問題を進めてもページはアンマウントされないため次の問題に引き継ぐ（11.6）。永続化はしない。「終了」で範囲選択に戻るとアンマウントされ、再読み込みでも初期値に戻る（11.2、11.7）。
- 「次へ」の位置: 定数 `NEXT_DOCK` を `nextDockClass(side)` に置き換える。`bottom` のオフセット、`z-10`、スペーサーは共通のまま、横方向だけを `right-4 lg:right-6`（右手用）／`left-4 lg:left-6`（左手用）にする（5.10、5.11、11.3、11.4、11.9）。Tailwind がクラスを検出できるよう、2つの完全な文字列を定数で持つ（動的な文字列連結はしない）。
- `ChoiceList` の `side` prop（省略時 `'right'`）: 列（`COLUMN`）の境界線を `side = 'right'` なら `border-l`、`'left'` なら `border-r` にする。行の DOM 上の順番も見た目と同じにする（左手用は列 → 選択領域）。`flex-row-reverse` は使わない（見た目と Tab 順がずれるため。10.3）。本文は常に左揃えのまま。「わからない」の行の判定後の `MarkCell` も同じ側に置く（4.7、5.9）。

#### 成績表示の正誤による色分け（Requirement 12、2026-11-17）

- 型: `type AnswerOutcome = 'correct' | 'incorrect'`（`QuestionStatsBar.tsx` から export）。
- `QuestionStatsBar`（`{ stats: QuestionStats; outcome: AnswerOutcome | null }`）:
  - 外側を `rounded border-2 px-2 py-1` の行にし、`outcome` が `null` のときは `border-transparent text-text-muted`、`'correct'` のときは `mark-correct border-correct`、`'incorrect'` のときは `mark-incorrect border-incorrect` を付ける（12.1、12.2、12.5、12.7）。色は選択肢の正誤表示と同じ基盤のトークンなので、両テーマのコントラストは基盤で担保済み。
  - 成績の文字列の前に正誤の文字の span（`inline-block w-[5em] font-bold`）を常に置き、`'correct'` は「○ 正解」、`'incorrect'` は「× 不正解」、`null` は空にする。枠と文字の領域を常に確保するため、判定の前後で大きさと位置が変わらない（12.4、12.8）。
  - 既存の `aria-live="polite"` のままにし、判定時に正誤と更新後の成績が読み上げられる。
  - 配置（`side`）は受け取らず、右手用・左手用で同じ表示にする（12.9）。
- `QuizPlayPage`: `deriveOutcome(state)` を同じファイル内の関数で定義する。`phase === 'judged'` かつ `selection !== null` のときだけ、`selection.choiceId !== null && selection.choiceId === correctChoiceId` なら `'correct'`、それ以外は `'incorrect'` を返し、それ以外の phase では `null` を返す（12.3、12.5、12.6）。判定は `sessionReducer` の `answered` と同じ式なので、成績の数え方と色が一致する。`sessionReducer` は変更しない。

#### キーボードショートカット（Requirement 13、2026-12-05）

- 解答画面の中だけで有効にする。購読は `QuizPlayPage` のマウント中だけ行い、他の画面や `AppLayout` には手を入れない。DB・RPC・`sessionReducer`・`ChoiceList` は変更しない。ショートカットは既存の操作（`answer`、「次へ」の処理）を呼ぶだけなので、記録・SRS・フラグ・正誤表示の要件（3〜7、12）はクリックと同じく満たされる。
- `shortcuts.ts`（純粋関数。DOM に依存しない）:

```typescript
export type ShortcutKeyInput = {
  key: string; // KeyboardEvent.key
  code: string; // KeyboardEvent.code（数字の判定に使う）
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean; // KeyboardEvent.isComposing または keyCode === 229
  repeat: boolean;
};
export type ShortcutTarget = {
  editable: boolean; // 文字の入力欄（input の文字系 type、textarea、select、contenteditable）
  interactive: boolean; // ボタン・リンク・チェックボックスなど、Enter で既定の操作がある要素（editable を含む）
};
export type ShortcutContext = {
  phase: SessionState['phase'];
  choiceCount: number; // 「わからない」を含まない選択肢の数
  helpOpen: boolean;
};
export type ShortcutAction =
  | { type: 'answer'; kind: 'normal' | 'guess'; index: number } // index は 1 始まり
  | { type: 'unknown' }
  | { type: 'next' }
  | { type: 'toggleHelp' }
  | { type: 'closeHelp' };

export function resolveShortcut(
  input: ShortcutKeyInput,
  target: ShortcutTarget,
  context: ShortcutContext,
): ShortcutAction | null;

export const SHORTCUT_HELP: readonly { keys: string; description: string; when: string }[];
```

- `resolveShortcut` の判定順（最初に当てはまったものを返す）:
  1. `ctrlKey`／`altKey`／`metaKey`、`isComposing`、`repeat`、`target.editable` のいずれかが真なら `null`（13.12、13.13）。
  2. `helpOpen` が真なら、`key === '?'` または `key === 'Escape'` のとき `closeHelp`、それ以外は `null`（13.9、13.10）。
  3. `key === '?'` なら `toggleHelp`（13.9。`?` は配列によって押すキーが違うため、文字の `key` で判定する）。
  4. `phase === 'answering'` のとき:
     - `code` が `DigitN`（N は 1〜9）: `Shift` ありなら `kind: 'guess'`、なしなら `kind: 'normal'`。`code` が `NumpadN`（N は 1〜9）かつ `Shift` なしなら `kind: 'normal'`（テンキーは `Shift` で別のキーになるため、「？」エリアは数字の段だけにする）（13.1〜13.3）。
     - `N > choiceCount` なら `null`（13.5）。
     - `code` が `Digit0`／`Numpad0` かつ `Shift` なしなら `unknown`（13.4）。
  5. `phase === 'judged'` のとき、`key` が `n`／`N`、または `key === 'Enter'` かつ `target.interactive` が偽なら `next`（13.6、13.7）。数字は解決しない（13.8）。
  6. それ以外（`loading`／`error`／`finished` を含む）は `null`（13.15）。
- `SHORTCUT_HELP`: 一覧の行（`1`〜`9`／`Shift` + `1`〜`9`／`0`／`Enter` または `N`／`?`）を、キー、動作、有効な状態（判定前・判定後・いつでも）の3列で持つ。一覧の表示の正本とし、`ShortcutHelpDialog` はこれを表にするだけにする。
- `useQuizShortcuts(context: ShortcutContext, onAction: (a: ShortcutAction) => void): void`:
  - `useEffect` で `document` に `keydown` を1回だけ登録し、最新の `context` と `onAction` は ref で参照する（解答のたびに付け外ししない）。
  - `event.target` から `ShortcutTarget` を作る（`editable`: `textarea`、`select`、`isContentEditable`、`input` のうち `checkbox`／`radio`／`button`／`submit`／`reset`／`range`／`color`／`file` 以外。`interactive`: `editable` に加え `button`、`a[href]`、`input`、`summary`、`[role=button]` などの `closest` で判定し、`disabled` の要素は含めない。マウスで選択肢を押すとそのボタンが判定後に `disabled` になるが、ブラウザによっては `event.target` がそのボタンのまま届くため、含めると `1`（クリック）→ `Enter` で次へ進めなくなる）。
  - `resolveShortcut` が `null` 以外を返したときだけ `event.preventDefault()` して `onAction` を呼ぶ。`null` のときは何もしない（ブラウザ・入力欄の動作を妨げない。13.12）。
- `ShortcutHelpDialog`（`{ open: boolean; onClose: () => void }`）:
  - `ConfirmDialog`（catalog）と同じ方式で `<dialog>` をモーダル表示し（`showModal` がない環境では `open` 属性）、開いたときの `document.activeElement` を保持して、閉じたときにそこへフォーカスを戻す（13.11）。catalog の部品は import しない（依存方向を守る）。
  - 見出し「キーボードショートカット」、`SHORTCUT_HELP` の表、「閉じる」ボタン（`tap-target focus-ring`、開いたときにフォーカス）を持つ。
  - `dialog` の `cancel` イベント（ブラウザの `Esc`）は `preventDefault` して `onClose` を呼ぶ。`?`／`Esc` は document の購読側の `closeHelp` で閉じる（`Esc` の `preventDefault` で `cancel` は起きない。どちらが先でも閉じる結果は同じ）。
- `QuizPlayPage`:
  - `const [helpOpen, setHelpOpen] = useState(false)` を持ち、`ShortcutHelpDialog` を section の末尾に置く（どの phase でも開ける）。
  - `useQuizShortcuts({ phase: state.phase, choiceCount: current?.choices.length ?? 0, helpOpen }, onShortcut)`。`onShortcut` は:
    - `answer`: `current.choices[index - 1]` があれば既存の `answer(kind, choice.id)`。
    - `unknown`: `answer('unknown', null)`。
    - `next`: `state.recordStatus === 'saved'` のときだけ、「次へ」ボタンと同じ `leaveAfterFlush(() => dispatch({ type: 'next' }))`（13.13）。
    - `toggleHelp`／`closeHelp`: `setHelpOpen`。
  - 新しい問題で問題文の見出し（`tabIndex=-1`、操作できる要素ではない）にフォーカスを移す既存の動作により、`1` → `Enter` の連続操作がそのまま通る。クリックで解答した場合は押したボタンが `disabled` になりフォーカスが `body` に移るため、`Enter` で次へ進める。
  - 選択肢に番号は表示しない（要件の範囲外。キーは `?` の一覧で確かめる）。

#### 選択肢の表示順のシャッフル（Requirement 14、2026-12-07）

- 表示の都合だけで決める順序のため、DB・RPC・`api.ts` は変えない。`getQuizQuestion` は従来どおり `position` 順の `choices` を返し、`QuizQuestion.choices` の型も変えない。
- `choiceOrder.ts`（純粋関数。乱数は引数で受け取る）:
  ```ts
  // items を並べ替えた新しい配列を返す。items は変更しない。
  // random は [0, 1) の値を返す関数。Fisher–Yates で、random が一様ならすべての並び順が等しい確率になる。
  export function shuffleChoices<T>(items: readonly T[], random: () => number): T[];
  ```
  - 末尾から `i = n - 1 … 1` について `j = Math.floor(random() * (i + 1))` と `i` を入れ替える。`random()` が 1 以上を返した場合に備え、`j` は `i` を上限に丸める。
  - 0 件・1 件はそのままの内容の新しい配列を返す。
- `QuizPlayPage`: 問題の取得の `useEffect` で、`question !== null` のときに `{ ...question, choices: shuffleChoices(question.choices, Math.random) }` を `questionLoaded` に渡す（14.1、14.2）。乱数を action の外で作るのは、同率の問題の順序（2.3）と同じく `sessionReducer` を純粋に保つため。
  - 並べ替えはこの1か所だけにする。`sessionReducer` は `questionLoaded` のときだけ `current` を置き換えるため、判定・記録の再試行・フラグの操作・配置の切り替え・一覧の開閉では順序が変わらない（14.3）。開発時の `StrictMode` で effect が2回走っても、先の取得は `active` で捨てられ、`questionLoaded` は `phase === 'loading'` のときの1回しか受け付けない。
  - `ChoiceList` は受け取った `choices` の順に描画し、`key` は `c.id` のままなので、再描画で行が入れ替わらない。「わからない」は `choices` の外で末尾に描画する（14.4）。
  - ショートカットは `current.choices[index - 1]` を引くため、画面の n 番目と一致する（14.5）。正誤は `isCorrect`、記録は `choiceId` で行うため位置に依存しない（14.6）。
- 作問の原則で位置に依存する選択肢（「上記すべて」など）は作らないため、位置を固定する選択肢は扱わない。

#### QuestionStatsBar / AnswerFeedback / SessionSummary

- `QuestionStatsBar`: 「正答 3 / 出題 5（60%）」の形式。出題数 0 は「未出題」。判定後は `session.stats` の更新値を表示する（6.1〜6.3）。
- `AnswerFeedback`: 判定後に問題の解説と、紐づく各キーワードの `keywordPath` を「 / 」で連結した階層パスを表示する（5.5、5.6）。判定前は描画しない（5.7）。
- `SessionSummary`: 「N 問解答、正答 M 問」と、範囲選択へ戻る導線（2.5）。

#### FlagForm

- 判定後かつ記録成功後に表示する。`listOpenFlags` の結果でチェックボックス（`QUESTION_FLAGS` の表示名）と自由入力を初期化する（7.1、7.3、7.7）。

```typescript
type Props = {
  initialFlags: readonly CheckboxFlagId[];
  initialComment: string | null;
  status: FlagSaveStatus;                           // flagAutosave の状態
  onChangeFlags: (flags: CheckboxFlagId[]) => void; // チェックの変更ごとに呼ぶ
  onCommitComment: (text: string) => void;          // textarea の blur で呼ぶ
  onRetry: () => void;
};
```

- チェックボックスの `onChange` で表示を即時に切り替え、変更後の集合で `onChangeFlags` を呼ぶ。保存中でもチェックボックスは操作可能にし、要求は `flagAutosave` が集約する（7.2、7.4）。
- 自由入力は入力中は保存しない。`onBlur` で `onCommitComment(text)` を呼び、変更有無の判定（正規化後に最後に保存したコメントと比較）は `flagAutosave` が行う。空白だけなら `null` として送り、未解消の `comment` 行を外す（7.5、7.9）。
- 保存ボタンと `form` の submit を持たない（Enter で送信しない）（7.10）。
- 状態表示: `role="status"`（`aria-live="polite"`）の1行に、`saving` は「保存中…」、`saved` は「保存しました」、`idle` は空。`failed` は `role="alert"` にエラー文と「再試行」ボタン（`onRetry`）。失敗中も入力（チェック・テキスト）は保持し、表示は利用者の最新の入力のままにする（7.6）。
- 各チェックボックスは `label` 付きで 44px の操作領域を持つ（10.3）。

#### flagAutosave.ts

```typescript
export type FlagSnapshot = { flags: CheckboxFlagId[]; comment: string | null }; // comment は正規化済み
export type FlagSaveStatus = { kind: 'idle' | 'saving' | 'saved' } | { kind: 'failed'; message: string };
export type FlagSaver = {
  setFlags(flags: CheckboxFlagId[]): void;
  commitComment(text: string): void; // normalizeComment 後、保存済みと同じなら何もしない
  retry(): void;
  flush(): Promise<boolean>;         // 実行中と未送信の要求が終わるまで待つ。成功なら true
  getStatus(): FlagSaveStatus;
  subscribe(listener: () => void): () => void;
};
export function createFlagSaver(
  initial: FlagSnapshot,
  save: (s: FlagSnapshot) => Promise<void>, // saveQuestionFlags(questionId, …) を束ねたもの
): FlagSaver;
```

- 既存の `save_question_flags`（集合全体を送ると未解消行をその集合に揃える冪等な RPC）をそのまま使い、DB・RPC は変更しない。変更1件ごとの RPC を新設しない。
- 「最新の希望値（desired）」と「最後に保存に成功した値（saved）」を持つ。同時に実行する RPC は1件だけにし、実行中に変更が来たら desired を上書きするだけにする。実行完了時に desired と送った値が違えば最新の desired を1回送る（直列化と集約。古い要求が後から届いて新しい状態を上書きすることがない）。
- チェックの保存では comment に blur で確定した値を送り、入力途中のテキストを保存しない（7.5）。
- 失敗時は `failed` にして自動再送しない。`retry` は最新の desired を送る（7.6）。失敗中に新しい変更が来た場合も最新の desired で再送する。
- 単体で検証できるよう React に依存しない（`QuizPlayPage` が `useSyncExternalStore` で状態を読む）。

#### QuizPlayPage（フラグの自動保存の追加分）

- `listOpenFlags` の取得後、問題ごとに `createFlagSaver` を1つ作り、`key={current.id}` の `FlagForm` に状態とコールバックを渡す。保存処理は `saveQuestionFlags(current.id, …)`。
- 「次へ」「終了」のクリック時は `await saver.flush()` してから遷移する。textarea にフォーカスがある状態でこれらを押すと `blur` が `click` より先に発火するため、コメントの要求は `flush` の前にキューに入る。`flush` が `false`（失敗）の場合は遷移せず、`FlagForm` の失敗表示と再試行を残す（7.6）。待機中のボタンは `disabled` にせず二重クリックを無視する（blur 直後の click を失わないため）。
- ページを閉じる・再読み込みする場合の未送信分は保証しない（チェックと blur は即時に送るため、失われうるのは実行中の要求に限られる）。

#### routes.tsx（変更）

- `{ path: 'quiz', element: <QuizStartPage />, nav: { label: '出題', group: 'learn', icon: GraduationCap, order: 1 } }` と `{ path: 'quiz/play', element: <QuizPlayPage /> }` を追加する。`public` を指定しないため保護ルートになる（10.1）。

## Data Models

### Domain Model

```mermaid
erDiagram
    questions ||--o{ answers : answered
    choices ||--o{ answers : selected
    questions ||--o| srs_states : scheduled
    questions ||--o{ question_flags : flagged
```

- 集約: 1件の解答（`answers` の行、`srs_states` の更新、`guessable` の付与）を `record_answer` で一体として更新する。
- 不変条件: `srs_states.review_count` は当該問題の `normal`／`unknown` の解答数と一致する。未解消の同じフラグは1つ。解消済みの行は変更しない。

### Physical Data Model

| テーブル | 列 | 制約・index |
| ---------- | ---- | ------------- |
| `answers` | `id uuid pk default gen_random_uuid()`、`owner_id`、`question_id uuid fk questions on delete restrict`、`choice_id uuid null fk choices on delete restrict`、`answer_kind text check in ('normal','guess','unknown')`、`is_correct boolean`、`client_answer_id uuid`、`answered_at timestamptz default now()` | unique `(owner_id, client_answer_id)`、index `(question_id, answered_at)`、check `(answer_kind = 'unknown') = (choice_id is null)`、check `answer_kind <> 'unknown' or not is_correct` |
| `srs_states` | `question_id uuid pk fk questions on delete restrict`、`owner_id`、`stability_days double precision check > 0`、`ease double precision check between 1.3 and 3.0`、`review_count integer check >= 1`、`lapse_count integer check >= 0`、`last_reviewed_at timestamptz`、`updated_at timestamptz` | — |
| `question_flags` | `id uuid pk default gen_random_uuid()`、`owner_id`、`question_id uuid fk questions on delete restrict`、`flag text check in ('guessable','low_value','needs_explanation','defective','comment')`、`note text null`、`status text check in ('open','resolved') default 'open'`、`created_at timestamptz default now()`、`resolved_at timestamptz null` | unique `(question_id, flag) where status = 'open'`、index `(question_id, status)`、check `(flag = 'comment') = (note is not null and length(btrim(note)) > 0)`、check `(status = 'resolved') = (resolved_at is not null)` |

### Data Contracts & Integration

- learning-stats: `question_stats` と `keyword_stats` を `select` で参照する（列は上表のとおり）。ヒストグラムのビン分けは learning-stats の責務。
- question-exchange:
  - 出力: `question_flags`（`question_id`、`flag`、`note`、`status`、`created_at`、`resolved_at`）、`question_stats`（`retention` を含む）、`keyword_stats` を参照する。フラグ識別子は `@/features/quiz/flags` の `QuestionFlagId` と `QuestionFlagStatus` を使う
  - 取込: 取込 RPC（`SECURITY INVOKER`）の中で、修正した問題 ID の配列を渡して `quiz_private.resolve_question_flags(p_question_ids uuid[])` を呼ぶ。「修正」の判定は question-exchange が行う。取込 RPC が `question_flags` に直接書き込むことはしない
- 定着率の意味: 前回の SRS 反映（通常の解答・わからない）からの経過時間に基づく想起確率の推定値（0〜1）。値が小さいほど優先して出題する。null は SRS 状態がないこと（`attempt_count = 0` なら未出題、1 以上なら「？」エリアの解答のみ）を表す。

## Error Handling

### Error Strategy

- 解答の記録失敗: 判定結果の表示を保ち、同じ `clientAnswerId` で再試行する。冪等のため二重記録されない（3.3、3.4）。
- 出題中に問題が無効化・削除された（`question_not_servable`）: 日本語のメッセージを表示し、「次へ」で `skipUnservable` を実行する。
- 取得失敗（科目、キーワード、候補、問題）: `role="alert"` と再試行（10.5）。
- フラグの保存失敗: 入力を保持して再試行（7.6）。自動保存のため、失敗中は「次へ」「終了」で遷移せず失敗表示を残す。
- 直接書き込み（`direct_write_forbidden`）、解消済みフラグの変更（`resolved_flag_immutable`）、内部関数の直接呼び出しは拒否され、UI からは発生しない（3.2、8.2、8.4）。

### Monitoring

個人用途のため外部監視は持たない。元のエラーを `console.error` に残す。

## Testing Strategy

### Unit Tests

- `order.test.ts`: 未出題が先（作成日時・ID 順）、定着率の低い順、`retention` が null（「？」のみ）を定着率 0 として扱う、同値時の決定的順序、解答済みの除外と全件解答で null、`countCandidates` の未出題数、入力不変（1.5、2.1〜2.5）
- `session.test.ts`: 判定前は `answered` 以外で判定状態にならない、`saving` 中の `next` と2回目の `answered` を無視、`recordFailed` → `retryRecord` で同じ `clientAnswerId`、`recordSucceeded` で成績と集計の置き換え、最後の問題で `finished`、`skipUnservable`（2.4、2.5、3.3〜3.5、5.7、5.8、6.2）
- `stats.test.ts`: 正解・誤答の即時反映、出題数 0 で「未出題」、`formatRetention` の3分岐（2.7、6.2〜6.4）
- `flags.test.ts`: 識別子と表示名の集合が `product.md` の表と一致、`CHECKBOX_FLAG_IDS` に `comment` を含まない、`normalizeComment` の空白処理（7.1、7.5、8.5）
- `range.test.ts`: URL との往復、不正値で null（1.7、10.6）
- `flagAutosave.test.ts`: 実行中の変更が集約され最後の値が1回だけ送られる、送信が直列で古い値が後に送られない、blur で保存済みと同じコメント（前後の空白の差だけを含む）は送らない、空白の blur で `comment = null` を送る、チェックの保存は確定済みのコメントを送る、失敗で `failed` になり自動再送しない、`retry` で最新値を送る、`flush` が実行中・未送信の完了を待ち結果を返す（7.2、7.4〜7.6、7.9）
- `api.test.ts`: 行変換（`correct_rate`・`retention` の null）、`toQuizErrorMessage` の各分岐（3.3、7.6、10.5）

### Component Tests

- `ChoiceList.test.tsx`: 末尾の「わからない」に「？」がない、判定前に解説・印がなく「？」がある、判定後に「？」ボタンがなくなり、正解の行に「正解」、選んだ不正解と選んだ「わからない」の行に「不正解」、それ以外の行に印がない（4.3、5.9）、正解時は選択＋正解、誤答時は選択＋誤答と正解の選択肢に正解表示、「わからない」選択時の表示、判定後のボタン `disabled`、「？」の `aria-label`、`--c-warn` 系の class を使わない（4.1、4.3、4.7、5.1〜5.5、5.7、5.8）
- `FlagForm.test.tsx`: 未解消フラグの選択済み表示、`guessable` の初期チェック、チェックの変更で `onChangeFlags` が呼ばれる、入力中は `onCommitComment` が呼ばれず blur で呼ばれる、保存ボタンがなく Enter で送信しない、`saving`／`saved` の `role="status"` 表示、`failed` で入力保持と再試行（7.1〜7.7、7.9、7.10）
- `QuizPlayPage.test.tsx`（追加分）: 保存中に「次へ」を押すと完了後に遷移する、保存失敗中は遷移しない（7.6）。判定前は「次へ」とスペーサーがない、判定後は `fixed` の class とスペーサーが付き、「次へ」が DOM 上で `FlagForm` の後にある（5.10、5.11、10.3）
- `QuestionStatsBar.test.tsx`: 未出題の表示と判定後の更新（6.1〜6.3）

- 成績表示の色分け（Requirement 12）: `QuestionStatsBar.test.tsx` — `outcome=null` で正誤の文字が空で `border-transparent`、`'correct'` で「○ 正解」と `mark-correct`、`'incorrect'` で「× 不正解」と `mark-incorrect`（12.1、12.2、12.4、12.5）。`QuizPlayPage.test.tsx` — 正解の選択で「○ 正解」、誤答・「わからない」で「× 不正解」、「？」エリアで正解を選ぶと「○ 正解」、次の問題で正誤の文字が消える、左手用でも同じ表示（12.3、12.6、12.9）。
- キーボードショートカット（Requirement 13）: `shortcuts.test.ts` — 判定前の `Digit1`〜`Digit9`／`Numpad1` で `normal`、`Shift`+`Digit2` で `guess`（`key` が `"` や `@` でも同じ）、`Shift`+`Numpad2` は `null`、`Digit0`／`Numpad0` で `unknown`、選択肢の数を超える数字で `null`、判定後の数字で `null`、判定後の `Enter`（非操作要素）・`n`・`N` で `next`、`target.interactive` での `Enter` は `null` だが `N` は `next`、`disabled` のボタンが `target` のときの `Enter` は `next`（`useQuizShortcuts` の `ShortcutTarget` の作り方とあわせて確かめる）、`?` で `toggleHelp`、一覧の表示中は `?`／`Escape` だけ `closeHelp` で数字・`Enter` は `null`、`ctrlKey`／`altKey`／`metaKey`／`isComposing`／`repeat`／`target.editable` で `null`、`loading`／`error`／`finished` で数字・`Enter` は `null` で `?` は有効（13.1〜13.10、13.12〜13.15）。`ShortcutHelpDialog.test.tsx` — `open` で見出しと `SHORTCUT_HELP` の全行が表示され「閉じる」にフォーカスがある、「閉じる」で `onClose`、閉じると開く前の要素にフォーカスが戻る（13.9、13.11）。`QuizPlayPage.test.tsx` — `1` で1番目、`Shift`+`Digit2` で2番目の「？」エリア、`0` で「わからない」として `recordAnswer` が呼ばれる。記録中の `Enter` は進まず、記録後の `Enter`／`N` で次の問題になる。フラグの自由入力欄で `n` や数字を入力しても解答・遷移しない。`?` で一覧が開き `Escape` で閉じる。一覧の表示中の数字では解答しない。左手用でも同じ（13.1、13.2、13.4、13.6、13.10、13.12〜13.14）。
- 選択肢の表示順のシャッフル（Requirement 14）: `choiceOrder.test.ts` — 4 件の入力に対し、各ステップの `j` を指定する乱数列（`(j + 0.5) / (i + 1)`）を 4! = 24 通りすべて与えると、24 通りの異なる並びがちょうど1回ずつ返る（一様性。14.1）。`random = () => 0` で `[b, c, d, a]` になる。入力の配列が変わらず、返り値が別の配列で要素の集合が同じ（14.7）。0 件・1 件。`random` が 1 を返しても範囲外を参照しない。`QuizPlayPage.test.tsx` — `./choiceOrder` を `vi.mock` し、既定は入力どおり（既存のテストの `-c1`／`-c2` の前提を保つ）、各テストで逆順を返すように差し替える。逆順のとき、選択肢のボタンが逆順に並び「わからない」が最後、`1` で最後に登録した選択肢の `choiceId` が `recordAnswer` に渡り、判定と ○ がその選択肢に付く（14.1、14.4〜14.6）。判定後・記録の失敗と再試行の後・配置の切り替えの後・一覧の開閉の後も並びが同じで、`shuffleChoices` の呼び出しは問題1件につき1回（14.3）。次の問題を取得すると、その問題の `position` 順の `choices` を渡して再び呼ばれる（14.2）。
- 配置の切り替え（Requirement 11）: `HandednessToggle.test.tsx` — 初期は「右手用」が `aria-pressed="true"`、「左手用」のクリックと Enter／Space で `onChange('left')`（11.1、11.8）。`ChoiceList.test.tsx` — `side='left'` で各行の最初の子が「？」ボタン（判定後は `mark-cell`）で `border-r` を持ち、`side='right'` で最後の子になる（11.3、11.4）。`QuizPlayPage.test.tsx` — 判定後に「左手用」に切り替えても選択・正誤・フラグの入力・成績が変わらず、「次へ」の親に `left-4` が付く。次の問題に進んでも左手用のまま（11.5、11.6）。

### E2E Tests（Playwright、ローカル Supabase、直列）

- `quiz.spec.ts`:
  - 科目選択 → 途中ノードを範囲に選ぶと、配下に紐づく問題を含む件数と未出題数が表示され、無効・削除の問題が含まれない。科目全体の件数も確認する（1.1〜1.5、1.8）
  - 出題対象 0 件の範囲で開始できない（1.6）
  - 開始 → 未出題の問題から出題され、全問解答で終了表示（解答数・正答数）（1.7、2.1、2.5）
  - 正解・誤答・「わからない」・「？」エリアそれぞれで、正誤表示、解説、キーワードの階層パス、成績の即時更新（4.2、4.4、5.1〜5.6、6.1〜6.4）
  - 判定後に「？」ボタンが消え、正解の行に ○、選んだ不正解・「わからない」の行に × が出る（4.3、5.9）
  - 「？」エリアの解答後に `guessable` が選択済み。保存ボタンがない、チェックだけで DB に未解消で記録され外すと消える、自由入力の blur で記録され同じ内容の再 blur では変わらない、空白にして blur でコメントが消える、textarea にフォーカスしたまま「次へ」を押してもコメントが記録される、再読み込み後の選択済み表示（7.1〜7.5、7.7、7.9、7.10）。既存の「フラグを保存」クリックの手順は、操作後に DB の値を `expect.poll` で待つ形へ置き換える
  - フラグ保存 RPC をネットワーク遮断で失敗させ、入力保持・再試行の表示、再試行で記録される（7.6）
  - 記録 RPC をネットワーク遮断で失敗させ、記録失敗の表示、「次へ」の無効、再試行で1件だけ記録される（3.3〜3.5）
  - 判定後の「次へ」の固定表示（5.10、5.11）: 390×844 と 1280×800 で、判定直後とページ最下部までスクロールした後の両方で、スクロールせずに「次へ」の `boundingBox` がビューポート内の右下にある。390×844 で「次へ」の下端が下部導線（`学習ナビゲーション`）の上端より上にある。最下部までスクロールした後、最後の内容（フラグの自由入力欄）の下端が「次へ」の上端より上にある。「次へ」の高さ・幅が 44px 以上。既存の「次へ」をクリックする手順は、固定表示でも操作できることを確かめるためそのまま使う（`scrollIntoViewIfNeeded` は不要になる）
  - 終了ボタンで範囲選択に戻り、記録済みの解答が成績に残る（10.6）
  - モバイル（390×844）で横スクロールなし、「？」エリアと選択領域が 44px 以上で重ならない、PC（1280×800）で同じ操作、Tab で全操作に到達できフォーカスが見える、学習区分の導線と未ログイン時のリダイレクト、ダークテーマ（`colorScheme: 'dark'`）での表示（1.9、4.6、10.1〜10.4）
  - 候補の取得をネットワーク遮断で失敗させ、エラーと再試行（10.5）
- `quiz-db.spec.ts`:
  - `other@example.com` のセッションで所有者の `answers`、`srs_states`、`question_flags`、`question_stats`、`keyword_stats` が0件（3.6、7.8、9.6）
  - `answers`・`srs_states`・`question_flags` への直接の insert／update／delete が `direct_write_forbidden` で拒否される（3.2）
  - `srs_next` の規則表の各行（初回、早すぎる正解、誤答、わからない、上下限）（3.1、4.2）
  - `record_answer`: 正解・誤答で `srs_states` が更新される、`guess` で `srs_states` が変わらず `guessable` が1件、同じ `client_answer_id` の2回呼び出しで1件、他の問題の選択肢で `choice_not_in_question` かつ何も記録されない、無効化後に `question_not_servable`（3.1、3.2、3.4、4.4、4.5）
  - 問題を無効化・削除しても `answers` が残り、`question_stats` と `keyword_stats` から除外される（3.7、9.4）
  - `question_stats` の各列と、`keyword_stats` で途中ノードが配下の問題を含む、同じ部分木の2キーワードに紐づく問題を1回だけ数える、出題数 0 で `correct_rate` が null（2.6、2.7、9.1〜9.3、9.5）
  - 1,050 問・1,200 キーワードの seed で `list_quiz_candidates`、`question_stats`、`keyword_stats` を `fetchAllPages` で全件取得して欠落・重複がない（9.7）
  - クライアントから `rpc('resolve_question_flags')` と `schema('quiz_private').rpc('resolve_question_flags')` が失敗する。テスト用の SQL 接続（`set role authenticated` と JWT クレームの設定）で、例外で終わるトランザクション内の呼び出しがロールバックされ、成功時は `open` だけが `resolved` になって `resolved_at` が記録され、解消済みの行が残り、変更できない（8.1〜8.5）

- 成績表示の色分け（Requirement 12）は `e2e/quiz.spec.ts` に追加する: 390×844 で、判定前は成績表示に正誤の文字がない。正解を選ぶと成績表示に「○ 正解」が出て、成績表示の `boundingBox` の高さと上端が判定前と同じ。次の問題で文字が消え、誤答で「× 不正解」が出る（12.1、12.2、12.4〜12.8）。
- キーボードショートカット（Requirement 13）は `e2e/quiz.spec.ts` に追加する: desktop で、`1` を押すと判定され「次へ」が出る。`Enter` で次の問題に進み、`Shift+Digit2` で2番目の選択肢が「？」エリアの解答として判定される（`guess` の記録は既存の `quiz-db.spec.ts` の確認に委ねる）。次の問題で `0` を押すと「わからない」が選択・誤答になる。`?` で一覧のダイアログが表示され、`Escape` で閉じて問題文の見出しにフォーカスが戻る。フラグの自由入力欄に `n1` を入力しても画面が変わらない（13.1、13.2、13.4、13.6、13.9、13.11、13.12）。
- 選択肢の表示順のシャッフル（Requirement 14）は `e2e/quiz.spec.ts` に追加する: 4 つの選択肢（登録順 A〜D）を持つ問題だけの科目で、`page.addInitScript` で `Math.random` を `() => 0` に固定して開く。表示順が B、C、D、A で「わからない」が最後（14.1、14.4）。`1` で B が選択・判定され、記録された解答の選択肢が B（14.5、14.6）。判定後も並びが変わらない（14.3）。DB の `choices` を `position` 順に読むと A〜D の登録順のまま（14.7）。既存のキーボードショートカットの E2E は、表示順を固定の前提にせず、画面の n 番目の選択肢の本文を読み取ってから期待値を決めるように直す。
- 配置の切り替え（Requirement 11）は `e2e/quiz.spec.ts` に追加する: 390×844 で、解答画面を開くと「右手用」が選択中で「？」エリアが選択肢の右端にある。「左手用」に切り替えると「？」エリアの `boundingBox` が選択領域より左にあり、判定後の「次へ」がビューポート内の左下にあり、下端が下部導線の上端より上、最下部までスクロールしても最後の内容の下端が「次へ」の上端より上にある。次の問題でも左手用のまま。再読み込みと「終了」→再開始で右手用に戻る（11.2〜11.4、11.6、11.7、11.9）。

## Security Considerations

- RLS は全テーブルで `USING` と `WITH CHECK` の両方を `owner_id = (select auth.uid())` に制限する。ビューは `security_invoker = true` で RLS を引き継ぐ。
- 履歴・SRS・フラグの書き込みは RPC と内部関数に限り、`guard_direct_write` トリガーで PostgREST からの直接書き込みを拒否する（解答履歴と定着率の改ざん防止）。
- 正誤判定は DB 側で行い、クライアントが送る正誤は信用しない。
- `quiz_private` は PostgREST の公開スキーマに含めない。`resolve_question_flags` は `SECURITY INVOKER` のため、呼び出し元の所有者の行しか解消できない。

## Performance & Scalability

- 候補と集計は DB 側で算出し、全件取得は `fetchAllPages`（1,000 件ずつ、一意キー順）で行う。
- `answers(question_id, answered_at)` で問題ごとの集計、`question_flags(question_id, status)` でフラグの取得を支える。`keyword_stats` は `keyword_subtree_ids` と上流の `keywords(parent_id)`、`question_keywords(keyword_id)` の index を使う。性能問題が測定された場合は、閉包テーブルを別の migration で追加する（`research.md` 参照）。

## 変更: 空の解説を表示しない（2026-11-08、要件 5.5）

- `AnswerFeedback.tsx`: 問題全体の解説が空（前後の空白だけを含む）なら段落を出さない。解説もキーワードの階層パスもないときは、枠（`section`）ごと表示しない
- `ChoiceList.tsx`: 選択肢の解説が空（前後の空白だけを含む）なら、選択肢の枠内の解説の区切りと段落を出さない（現在の `!== ''` を `trim()` で判定する）
- データの取得・型は変えない（空の文字列のまま受け取る）

## 変更: 同率の問題の順序をセッションごとにランダムにする（2026-11-08、要件 2.3）

- `order.ts`: `compareCandidates(a, b, tieBreak)` の最後の比較を、問題 ID の順から `tieBreak`（問題 ID → 乱数）の昇順に変える。乱数が等しいとき（実質起こらない）だけ問題 ID で決め、比較を全順序に保つ。未出題は作成日時、出題済みは定着率と最後に解答した日時の比較は変えない
- `session.ts`: `candidatesLoaded` のときに候補ごとの乱数を1回だけ作り、セッションの状態に持つ。乱数の生成は action の外（`QuizPlayPage` の dispatch 時）で行い、reducer を純粋に保つ。再試行で候補を読み直したときは新しい乱数にしてよい（新しいセッションの扱い）
- テストは乱数を差し替えて、同率の順序が乱数どおりになること、同じセッションでは順序が変わらないことを確かめる

## 変更: 「？」エリアの guessable は正解のときだけ付ける（2026-11-08、要件 4.4、7.7）

- 新しい migration `supabase/migrations/20261109000100_quiz_guess_flag_on_correct.sql` で `public.record_answer` を `create or replace` し、`guess` の分岐で `guessable` を付ける処理を `v_is_correct` が真の場合に限る。SRS を変えない点（4.5）と、成績に数える点は変えない。権限（revoke／grant）は同じ内容で付け直す
- 判定後のチェックボックスは `listOpenFlags` の結果をそのまま初期値にするため、フロントエンドは変えない（7.7 は DB の付与条件で満たす）
- E2E: `e2e/quiz-db.spec.ts` の「？」エリアのテストを、正解で1件付く・不正解では付かない・SRS を変えない、に分けて確かめる

## 変更: PC 向けの幅では配置の切り替えを出さず右手用に固定する（2026-11-22、要件 11.1、11.10）

- PC 向けの幅は、`AppLayout` が下部の学習ナビゲーションを隠す `lg`（1024px 以上）と同じにする
- `src/lib/useMediaQuery.ts` に `useMediaQuery(query)`（`window.matchMedia` の `change` を購読し、現在の一致を返す）を置く
- `QuizPlayPage` は `const wide = useMediaQuery('(min-width: 1024px)')` を持ち、表示に使う配置を `wide ? 'right' : side` とする。`HandednessToggle` は `wide` の間は描画しない。`side` の state は残し、幅が狭くなったときは選んでいた配置に戻る（11.6、11.7 は変えない）
- 「次へ」の固定位置は表示に使う配置から `nextDockClass` で決める（左手用の `lg:left-6` は実質使われなくなるが、幅の切り替え直後のちらつきを避けるため残す）
- テスト: `QuizPlayPage.test.tsx` で `matchMedia` を差し替え、PC 幅で切り替えが出ず右手用で表示されること、狭い幅では従来どおりであることを確かめる。E2E は mobile で従来の確認、desktop で切り替えが表示されず「？」が右端、「次へ」が右下にあることを確かめる


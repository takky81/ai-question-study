# Research & Design Decisions

## Summary

- **Feature**: `quiz-session`
- **Discovery Scope**: Extension（app-foundation と subject-catalog の契約の上に、出題・解答履歴・SRS・フラグ・集計を追加する。コードベースは未実装で、上流の design.md の契約を前提とする）
- **Key Findings**:
  - 解答の記録・SRS 更新・`guessable` フラグの自動付与は、1つの RPC の単一トランザクションにまとめる必要がある。SRS の更新計算は SQL の不変関数として分離すると、原子性と「副作用のない関数」の両方を満たせる
  - 定着率は時刻に依存する値（忘却曲線）であるため、保存せずビューで `now()` から算出すると、出題順・統計・出力の全利用者が同じ値を見る
  - フラグ解消関数は「取込 RPC から呼べ、クライアントから呼べない」必要がある。PostgREST が公開しないスキーマに置き、`SECURITY INVOKER` のまま `authenticated` に `EXECUTE` を与えれば、RLS を保ったまま両立する

## Research Log

### 上流契約の確認

- **Context**: 上流の契約を再定義しないため
- **Sources Consulted**: `.kiro/specs/app-foundation/design.md`、`.kiro/specs/subject-catalog/design.md`
- **Findings**:
  - app-foundation: `APP_ROUTES`／`AppRoute`（`nav.group = 'learn'`）、`fetchAllPages(fetchPage, context)`、`supabase`、`useAuth`、テーマトークン `--c-correct`（赤）／`--c-incorrect`（青）、共通 class `.choice-selected`、`.mark-correct`、`.mark-incorrect`、`.focus-ring`、`.tap-target`
  - subject-catalog: テーブル `subjects`、`keywords`、`questions`、`choices`、`question_keywords`、ビュー `servable_questions`（`disabled_at is null and deleted_at is null`）、SQL 関数 `keyword_subtree_ids(p_keyword_id uuid) returns setof uuid`（自身を含む）、TS の `buildKeywordTree`、`keywordPath`、`keywordSubtreeIds`（`src/lib/keywordTree.ts`）、`choices.removed_at`、`catalog_private` スキーマの方式、解答履歴は `questions.id`／`choices.id` を外部キーで参照してよい
- **Implications**: 本 spec は `routes.tsx` に行を足し、新しい migration を追加するだけで上流のファイル構造は変えない。出題候補は必ず `servable_questions` を通す

### SRS の方式

- **Context**: brief は SRS の方式を設計で決め、定着率を1つの数値として公開することを求める
- **Sources Consulted**: SM-2 の安定度・容易度の考え方、指数型の忘却曲線（想起確率 R = 0.9^(経過日数 / 安定度)）
- **Findings**: 選択問題・個人利用・3段階の評価（正解／誤答／わからない）では、多数のパラメータを最適化する方式は過剰である。安定度（日）と容易度の2値と経過時間から想起確率を出す方式で、「定着率が低い順」に直接使える 0〜1 の値が得られる
- **Implications**: `srs_states` に安定度・容易度・回数を保存し、定着率はビューで算出する。評価は `good`（正解）、`again`（誤答）、`blackout`（わからない、最低評価）の3値とする

### クライアントから呼べない SQL 関数

- **Context**: tech.md の「他の RPC の内部からだけ呼ぶ SQL 関数は、クライアントから直接呼べないようにする」
- **Findings**: PostgREST は `config.toml` の `[api] schemas` に列挙したスキーマ（既定は `public`、`graphql_public`）の関数だけを公開する。`SECURITY INVOKER` の取込 RPC から呼ぶには、呼び出し元ロール（`authenticated`）にスキーマの `USAGE` と関数の `EXECUTE` が必要である
- **Implications**: `quiz_private.resolve_question_flags` を `quiz_private` スキーマに置き、`[api] schemas` に含めない。E2E で `rpc('resolve_question_flags')` と `schema('quiz_private')` の呼び出しが失敗することを確認する

### 集計ビューの性能

- **Context**: キーワードごとの集計は部分木を含む
- **Findings**: `keyword_subtree_ids` を各キーワードに `lateral` で適用すると、キーワード数 × 部分木の再帰になる。個人利用の規模（キーワード数千）では許容範囲で、契約上の部分木の定義を1か所に保てる
- **Implications**: `keyword_stats` は `keyword_subtree_ids` を使う。閉包テーブルの導入は性能問題が測定されてから検討する

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
| -------- | ------------- | ----------- | --------------------- | ------- |
| SQL で SRS 更新を計算 | `record_answer` 内で不変関数 `srs_next` を呼ぶ | 原子性、二重計算なし、改ざん不可 | TS のユニットテストで検証できない | 採用。E2E で表形式の検証を行う |
| TS で計算し RPC に渡す | クライアントの純粋関数で次状態を計算 | Vitest で検証しやすい | 古い状態からの計算、正誤の改ざん、整合性検査の二重化 | 不採用 |
| 定着率を列として保存 | 解答時に値を保存 | 読み取りが単純 | 時間経過で値が古くなる | 不採用 |

## Design Decisions

### Decision: SRS の更新計算を SQL の不変関数にする

- **Context**: 3.2（記録と更新の一体性）と tech.md の「SRS の更新計算は副作用のない関数として分離する」
- **Alternatives Considered**:
  1. TS の純粋関数で計算し、RPC が結果を保存する
  2. SQL の `immutable` 関数で計算し、RPC 内で呼ぶ
- **Selected Approach**: 2。`quiz_private.srs_next` は入力の状態・評価・経過日数だけから次の状態を返す
- **Rationale**: 正誤の判定と状態の読み取り・更新を同じトランザクション内で行い、行ロックで並行解答の競合を防げる
- **Trade-offs**: 計算規則のテストはローカル Supabase 上の E2E（表形式の入力と期待値）になる
- **Follow-up**: 計算規則を変える場合は新しい migration で関数を置き換える

### Decision: 冪等な解答の記録

- **Context**: 3.4（再試行で1回だけ記録）
- **Selected Approach**: クライアントが解答ごとに `client_answer_id`（UUID）を生成し、再試行でも同じ値を送る。`answers` の unique `(owner_id, client_answer_id)` により、2回目は既存の結果を返して何も変更しない
- **Rationale**: 応答の喪失（記録済みだが応答が届かない）でも二重記録しない

### Decision: 出題セッションを DB に保存しない

- **Context**: 2.5（セッション内で1回ずつ）、10.6（終了で記録済みの解答を保持）
- **Selected Approach**: セッションは画面の React state（候補一覧と解答済み集合）に置く。解答は1件ごとに DB に記録されるため、終了・再読み込みで失われるのはセッションの進行だけである
- **Rationale**: 要件にセッションの再開はない。テーブルを増やさない（Simplification）

### Decision: フラグの状態と記録の外し方

- **Context**: 7.3〜7.5、8.1〜8.2
- **Selected Approach**: `question_flags` は1行1フラグ。`status` は `open`／`resolved`。未解消の同じフラグは部分 unique index で1つに限る。所有者がチェックを外した未解消のフラグは行を削除する（解消ではなく取り消しのため）。解消済みの行は変更・削除しない
- **Rationale**: 解消済みは履歴として残し、未解消は「現在の指摘」として常に一意に保てる

### Decision: 一般化（Generalization）

- 範囲選択（1.3）、キーワード集計（9.2）、候補取得はいずれも「キーワードの部分木に紐づく出題対象の問題」の特殊例であり、SQL では `keyword_subtree_ids` と `servable_questions` の組み合わせ1種類で表す
- 問題の成績表示（6.x）と集計（9.1）は同じ `question_stats` ビューを使い、解答直後は `record_answer` の返り値で同じ列を返す

### Decision: 採用と構築（Build vs. Adopt）

- SRS ライブラリ（FSRS の実装など）は採用しない。TS ライブラリでは DB 内の原子的更新に使えず、評価が3値の本機能には規則が少ない独自式で足りる
- 正誤表示・フォーカス・操作領域は app-foundation の共通 class を使い、新しい UI ライブラリを追加しない

### Decision: 簡素化（Simplification）

- セッション用テーブル、フラグ用の別状態テーブル、定着率の保存列を持たない
- 範囲内の候補件数は候補一覧の取得結果からクライアントで数え、件数専用の API を持たない

### Decision: 2026-11-05 要件変更（判定後の ○× 表示とフラグの自動保存）

- 背景: 4.3 を判定前だけに限定し、5.9（判定後は「？」の位置に ○／×）、7.2／7.4（チェックで即時保存）、7.5／7.9（blur で変更時だけコメント保存、空白なら外す）、7.10（保存ボタンなし）を追加した
- 調査: 既存の `save_question_flags` は集合全体を受けて未解消行を揃える冪等な RPC で、空のコメントでは行を削除する。1件ごとの追加・削除 RPC を作らなくても自動保存を実現できる
- 選択: DB・RPC は変更しない。クライアントに `flagAutosave.ts`（同時実行1件、実行中の変更は最新値に集約、完了後に差分があれば再送）を置き、順序の逆転を防ぐ。チェックの保存では blur で確定したコメントを送る
- 遷移時: blur は click より先に発火するため、「次へ」「終了」は `flush` を待ってから遷移し、失敗なら留まる
- 却下: 変更ごとの並列 RPC（順序逆転の恐れ）、デバウンス（7.2 の「待たずに」と合わず、遷移時の取りこぼしが増える）、保存中の「次へ」の無効化（blur 直後の click が無効なボタンに当たり操作が失われる）
- ChoiceList: 右端の 44px 列を判定前後で共有し、判定後は非ボタンの印セルにして本文の折り返しを変えない

- 2026-11-07（5.10、5.11）: 判定後の「次へ」は `position: fixed` で画面右下に置く。`sticky` は `section` の範囲でしか効かず、内容が短いと右下に来ないため却下。モバイルは下部導線（約 49px＋セーフエリア）の上に `bottom: calc(4rem + env(safe-area-inset-bottom))`、PC は `1.5rem`。判定中だけ末尾に 80px のスペーサーを置き、最後の内容が隠れないようにする。`z-10` でヘッダー・下部導線（`z-20`）より下。DOM 位置は変えずフォーカス順（10.3）を保つ。下部導線の高さを CSS 変数で共有する案は、共通レイアウト（app-foundation の所有）の変更が要るため採らず、E2E の `boundingBox` で重なりを検証する
- リスク: 下部導線の高さが将来変わると重なる恐れ — E2E で下部導線の上端と「次へ」の下端を比較して検出する

- 2026-11-17（Requirement 11、4.3、5.10、5.11）: 右手用・左手用の配置切り替え。発見は軽量（既存の `ChoiceList` の列と `NEXT_DOCK` だけが位置を持つ）。配置は `QuizPlayPage` の `useState` で持ち、永続化しない（要件 11.7。所有者の回答「保持しなくていい」）。`sessionReducer` に入れる案は、解答の状態遷移と無関係な表示設定を混ぜるため却下。左手用の列は `flex-row-reverse` ではなく DOM の順番を入れ替えて置く（見た目の順と Tab 順を一致させるため）。Tailwind の検出のため「次へ」の位置は2つの完全な class 文字列で持つ。DB・RPC・共通レイアウトの変更なし

## Risks & Mitigations

- 「？」エリアと選択領域の誤タップ — 「？」エリアを右端の独立したボタン（44px 以上、境界線と余白で分離）にし、E2E でモバイル幅のタップ位置を検証する
- 解答直後の定着率が高く見える（直後は想起確率が 1 に近い） — 忘却曲線の性質として受け入れる。誤答・わからないは安定度が小さく、短時間で値が下がる
- `quiz_private` を誤って `[api] schemas` に追加する — Revalidation Triggers に記載し、E2E で呼び出し不可を検証する
- キーワード集計の再帰コスト — 1,200 キーワードの seed で取得時間を E2E で確認し、問題があれば閉包テーブルを別 migration で追加する

## References

- `.kiro/specs/app-foundation/design.md` — ルート、テーマトークン、ページング
- `.kiro/specs/subject-catalog/design.md` — スキーマ、`servable_questions`、`keyword_subtree_ids`、`keywordTree.ts`
- `.kiro/steering/tech.md`、`.kiro/steering/product.md` — 実装標準、問題フラグの定義

## 2026-11-17: 成績表示の正誤による色分け（Requirement 12）

- 調査範囲: 軽量（既存の `QuestionStatsBar`、`session.ts` の判定式、`src/index.css` の正誤トークン）。
- 発見: 基盤の正誤色は「正解＝赤（`--c-correct`）、不正解＝青（`--c-incorrect`）」で、選択肢の ○× と同じ。要件 12.7 に従い、成績表示もこのトークンを使う（緑／赤は採用しない）。
- 決定: 正誤は `sessionReducer` に新しい状態を足さず、`selection` と `correctChoiceId` から画面側で導く。判定式は `answered` と同じにし、成績の加算と色を一致させる。
- 決定: レイアウトのずれ（12.8）を防ぐため、通常時も透明の枠と正誤の文字の領域を確保する。

## 2026-12-05: 解答画面のキーボードショートカット（Requirement 13）

- 調査範囲: 軽量（`QuizPlayPage` の `answer`／「次へ」の処理と `leaveAfterFlush`、`sessionReducer` の `answered`／`next` の条件、`ChoiceList` の表示順とボタンの `disabled`、`AppLayout` の document の `keydown`、catalog の `ConfirmDialog`）。外部ライブラリは使わない（ショートカットのライブラリを入れるほどの規模ではなく、`tech.md` のパッケージ追加の方針にも合わせる）。
- 発見: 既存の document の `keydown` は `AppLayout` のメニューを閉じる `Escape` だけで、メニューが開いているときに限る。解答画面のショートカットは一覧が開いているときだけ `Escape` を使うため衝突しない。
- 発見: `sessionReducer` は `answered` を `phase === 'answering'` のときだけ、`next` を `judged` かつ `saved` のときだけ受け付ける。ショートカットはこの既存の条件と「次へ」ボタンの処理（`leaveAfterFlush`）を通すだけで 3.5、7.6 を満たす。
- 発見: 新しい問題で問題文の見出し（`tabIndex=-1`）にフォーカスが移り、クリックで解答したボタンは `disabled` になる。どちらも「操作できる要素」ではないため、`1` → `Enter` の連続操作で `Enter` が奪われない。
- 決定: 数字は `KeyboardEvent.code`（`DigitN`）で判定する。JIS 配列では `Shift`+`2` の `key` が `"` になるなど、配列で文字が変わるため（13.3）。`?` は逆に配列でキーの位置が変わるため `key` で判定する。テンキーは `Shift` を押すと NumLock の状態で別のキーとして届くため、「？」エリアは数字の段だけにし、通常の選択と「わからない」はテンキーでも受け付ける。
- 決定: 自動リピート（`event.repeat`）は無視する。数字を押し続けたまま次の問題に進んだときに、次の問題へ意図しない解答をしないため。
- 決定: キーの解釈を DOM から切り離した純粋関数 `resolveShortcut` にし、表で単体テストする。購読はフックに分け、`QuizPlayPage` の増分を小さくする。
- 決定: 一覧は `ConfirmDialog` と同じ `<dialog>` のモーダルとフォーカスを戻す方式にする。catalog の部品は import せず、quiz に置く（依存方向 quiz → catalog/types だけを守る）。
- 合成（Synthesis）: 一覧の内容は `SHORTCUT_HELP` の定数1つを正本にし、ダイアログとテストで共有する。共通のショートカットの仕組み（アプリ全体）は、他の画面に要件がないため作らない。


## 2026-12-07: 選択肢の表示順のシャッフル（Requirement 14）

- 調査範囲: 軽量（`api.ts` の `getQuizQuestion` の `position` 順の取得、`QuizPlayPage` の問題の取得と `questionLoaded`、`sessionReducer` の `current` の更新条件、`ChoiceList` の描画順と `key`、`shortcuts.ts` の `current.choices[index - 1]`、既存のテストで表示順に依存している箇所）。外部ライブラリは使わない。
- 発見: 表示とショートカットは同じ `state.current.choices` を使い、正誤判定（`isCorrect`）と記録（`choiceId`）は位置に依存しない。そのため取得直後に配列を並べ替えるだけで 14.3〜14.6 を満たし、`session.ts`・`ChoiceList`・`shortcuts.ts` は変えなくてよい。
- 発見: `state.current` は `questionLoaded` のときだけ置き換わる。判定・記録の再試行・フラグ・配置・一覧の開閉は `current` を変えないので、表示中に並びが変わることはない（14.3）。
- 発見: `QuizPlayPage.test.tsx` のショートカットのテスト（`-c1`／`-c2` を期待）と `e2e/quiz.spec.ts` のショートカットの E2E（1番目が正解、2番目が誤答を期待）が登録順の表示に依存している。
- 決定: 並べ替えは Fisher–Yates の純粋関数 `shuffleChoices` にし、乱数関数を引数で受け取る。同率の問題の順序（2.3）と同じく、乱数は `QuizPlayPage` の dispatch の前に使い、`sessionReducer` を純粋に保つ。
- 決定: 並べ替えた順は保存しない（DB・URL・state のいずれにも残さない）。再出題のたびに新しく決める要件（14.2）に合い、登録順（14.7）にも触れない。
- 決定: テストでは、コンポーネントテストは `choiceOrder` を `vi.mock` で差し替え、既定を恒等にして既存の期待値を保つ。E2E は `Math.random` を `() => 0` に固定して並びを決定的にし、既存のショートカットの E2E は画面の並びを読んでから期待値を決める形に直す。
- 合成（Synthesis）: 同率の問題の順序の乱数と、選択肢の並べ替えの乱数は目的と寿命が違う（前者はセッション中固定、後者は表示ごと）ため、共通化しない。位置を固定する選択肢は、作問の原則で位置に依存する選択肢を作らないため扱わない。

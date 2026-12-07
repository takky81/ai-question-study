import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { OWNER_EMAIL, OWNER_PASSWORD, loginAsOwner, loginHeading } from './helpers';

// quiz-session の利用者経路: 範囲選択 → 解答 → 判定表示 → フラグ → 終了、記録・取得の失敗と再試行、
// レスポンシブ・キーボード・ダークテーマ・導線を、画面から確認する（mobile と desktop の両方で実行）。
// 問題はこのファイルが実行ごとに作る科目にだけ作り、seed の問題には解答を作らない。
// 解答・SRS・フラグは FK が on delete restrict のため、後片付けで子テーブルを先に消してから科目を消す。

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const NAME_PREFIX = 'quiz-ui-';
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_ai-question-study';
const RECORD_RPC = '**/rest/v1/rpc/record_answer*';
const CANDIDATES_RPC = '**/rest/v1/rpc/list_quiz_candidates*';
const FLAGS_RPC = '**/rest/v1/rpc/save_question_flags*';

function loadEnv(): { url: string; key: string } {
  const env: Record<string, string> = {};
  try {
    for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m?.[1] !== undefined) env[m[1]] = m[2] ?? '';
    }
  } catch {
    // .env.local がなければ環境変数だけを使う
  }
  const url = process.env.VITE_SUPABASE_URL ?? env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY が必要です');
  return { url, key };
}

// テスト用の SQL 接続（postgres として psql を実行する）
function sqlOk(script: string): string[] {
  try {
    const out = execFileSync(
      'docker',
      [
        'exec',
        '-i',
        DB_CONTAINER,
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-X',
        '-q',
        '-At',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    return out.split(/\r?\n/).filter((l) => l.length > 0);
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(err.stderr ?? err.message);
  }
}

// このファイルが作った科目の解答・SRS・フラグをトリガーを止めて消し、科目ごと物理削除する
function cleanupSubjects(): void {
  sqlOk(`begin;
set local session_replication_role = replica;
create temp table t_q on commit drop as
  select q.id from public.questions q join public.subjects s on s.id = q.subject_id
  where s.owner_id = '${OWNER_ID}' and s.name like '${NAME_PREFIX}%';
delete from public.answers where question_id in (select id from t_q);
delete from public.srs_states where question_id in (select id from t_q);
delete from public.question_flags where question_id in (select id from t_q);
set local session_replication_role = origin;
delete from public.subjects where owner_id = '${OWNER_ID}' and name like '${NAME_PREFIX}%';
commit;`);
}

function answerCount(questionId: string): number {
  return Number(sqlOk(`select count(*) from public.answers where question_id = '${questionId}';`)[0]);
}

function answerKinds(questionId: string): string[] {
  return sqlOk(
    `select answer_kind || ':' || is_correct from public.answers where question_id = '${questionId}' order by answered_at;`,
  );
}

// 記録された解答で選んだ選択肢の本文（解答の古い順。「わからない」は空文字）
function answeredBodies(questionId: string): string[] {
  return sqlOk(
    `select coalesce(c.body, '') from public.answers a left join public.choices c on c.id = a.choice_id
     where a.question_id = '${questionId}' order by a.answered_at;`,
  );
}

// 問題カタログに登録された選択肢の本文（登録順 = position 順）
function registeredBodies(questionId: string): string[] {
  return sqlOk(
    `select body from public.choices where question_id = '${questionId}' and removed_at is null order by position;`,
  );
}

function openFlags(questionId: string): string[] {
  return sqlOk(
    `select flag || coalesce(':' || note, '') from public.question_flags
     where question_id = '${questionId}' and status = 'open' order by flag;`,
  );
}

// ---- データ作成（所有者の supabase-js と save_question RPC） ----

let owner: SupabaseClient;
let run = '';

async function createSubject(name: string): Promise<{ id: string; name: string }> {
  const full = `${run}-${name}`;
  const { data, error } = await owner.from('subjects').insert({ name: full }).select('id').single();
  if (error) throw error;
  return { id: data.id as string, name: full };
}

async function createKeyword(subjectId: string, name: string, parentId: string | null = null): Promise<string> {
  const { data, error } = await owner
    .from('keywords')
    .insert({ subject_id: subjectId, parent_id: parentId, name })
    .select('id')
    .single();
  if (error) throw error;
  return data.id as string;
}

type ChoiceInput = { body: string; explanation: string; isCorrect: boolean };

// 選択肢は省略時「<stem>の正解」（正解）と「<stem>の誤答」の登録順。作成順を一意にするため1問ずつ作る
async function createQuestion(
  subjectId: string,
  stem: string,
  keywordIds: string[],
  choices: ChoiceInput[] = [
    { body: `${stem}の正解`, explanation: `${stem}の正解の解説`, isCorrect: true },
    { body: `${stem}の誤答`, explanation: `${stem}の誤答の解説`, isCorrect: false },
  ],
): Promise<string> {
  const { data, error } = await owner.rpc('save_question', {
    p: {
      id: null,
      subjectId,
      kind: 'keyword',
      stem,
      explanation: `${stem}の全体解説`,
      keywordIds,
      choices,
    },
  });
  if (error) throw error;
  return data as string;
}

type FlowData = {
  subject: { id: string; name: string };
  mid: string;
  empty: string;
  q: Record<'q1' | 'q2' | 'q3', string>;
};
let flow: FlowData;
let flagsSubject: { id: string; name: string };
let flagsQuestion: string;
let retrySubject: { id: string; name: string };
let retryQuestion: string;
let uiSubject: { id: string; name: string };
let handSubject: { id: string; name: string };
let guessWrongSubject: { id: string; name: string };
let guessWrongQuestion: string;
let keySubject: { id: string; name: string };
let keyQuestions: string[];
let shuffleSubject: { id: string; name: string };
let shuffleQuestion: string;

test.beforeAll(async ({}, testInfo) => {
  run = `${NAME_PREFIX}${testInfo.project.name}-${Date.now()}`;
  cleanupSubjects();
  const { url, key } = loadEnv();
  owner = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await owner.auth.signInWithPassword({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
  if (error) throw error;

  // 親 > 中 > 葉 と、問題のない「空」。問4 は無効化、問5 は削除、問6 は親だけに紐づく（中の範囲外）
  const subject = await createSubject('流れ');
  const parent = await createKeyword(subject.id, '親');
  const mid = await createKeyword(subject.id, '中', parent);
  const leaf = await createKeyword(subject.id, '葉', mid);
  const empty = await createKeyword(subject.id, '空');
  const q1 = await createQuestion(subject.id, '問1', [mid]);
  const q2 = await createQuestion(subject.id, '問2', [leaf]);
  const q3 = await createQuestion(subject.id, '問3', [mid, leaf]);
  const q4 = await createQuestion(subject.id, '問4', [leaf]);
  const q5 = await createQuestion(subject.id, '問5', [mid]);
  await createQuestion(subject.id, '問6', [parent]);
  const now = new Date().toISOString();
  const d1 = await owner.from('questions').update({ disabled_at: now }).eq('id', q4);
  if (d1.error) throw d1.error;
  const d2 = await owner.from('questions').update({ deleted_at: now }).eq('id', q5);
  if (d2.error) throw d2.error;
  flow = { subject, mid, empty, q: { q1, q2, q3 } };

  flagsSubject = await createSubject('フラグ');
  const fk = await createKeyword(flagsSubject.id, 'フラグ語');
  flagsQuestion = await createQuestion(flagsSubject.id, '旗問', [fk]);

  retrySubject = await createSubject('再試行');
  const rk = await createKeyword(retrySubject.id, '再試行語');
  retryQuestion = await createQuestion(retrySubject.id, '再問', [rk]);

  uiSubject = await createSubject('表示');
  const uk = await createKeyword(uiSubject.id, '表示語');
  await createQuestion(uiSubject.id, '表示問', [uk]);

  handSubject = await createSubject('配置');
  const hk = await createKeyword(handSubject.id, '配置語');
  await createQuestion(handSubject.id, '配置問1', [hk]);
  await createQuestion(handSubject.id, '配置問2', [hk]);

  guessWrongSubject = await createSubject('推測誤答');
  const gk = await createKeyword(guessWrongSubject.id, '推測語');
  guessWrongQuestion = await createQuestion(guessWrongSubject.id, '推問', [gk]);

  keySubject = await createSubject('ショートカット');
  const kk = await createKeyword(keySubject.id, 'ショートカット語');
  keyQuestions = [];
  for (const stem of ['鍵問1', '鍵問2', '鍵問3']) keyQuestions.push(await createQuestion(keySubject.id, stem, [kk]));

  // 登録順 A〜D の4択（正解は登録順で先頭の A）
  shuffleSubject = await createSubject('並べ替え');
  const sk = await createKeyword(shuffleSubject.id, '並べ替え語');
  shuffleQuestion = await createQuestion(
    shuffleSubject.id,
    '並問',
    [sk],
    (['A', 'B', 'C', 'D'] as const).map((x) => ({
      body: `並問の選択肢${x}`,
      explanation: `並問の選択肢${x}の解説`,
      isCorrect: x === 'A',
    })),
  );
});

test.afterAll(async () => {
  await owner?.auth.signOut();
  cleanupSubjects();
});

// ---- 画面操作の補助 ----

const startButton = (page: Page) => page.getByRole('button', { name: '開始', exact: true });
const nextButton = (page: Page) => page.getByRole('button', { name: '次へ', exact: true });
const treeItem = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });
const choiceItem = (page: Page, body: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('button', { name: body, exact: true }) });
const statsBar = (page: Page) => page.locator('p', { hasText: /正答 \d+ \/ 出題 \d+（.+）/ });
const choiceList = (page: Page) =>
  page.getByRole('list').filter({ has: page.getByRole('button', { name: 'わからない', exact: true }) });

// 画面上の選択肢の並び（「わからない」を含む）。「？」エリアのボタンは除く
async function displayedChoices(page: Page): Promise<string[]> {
  return choiceList(page)
    .getByRole('button', { name: /^(?!推測で解答: )/ })
    .allTextContents();
}

async function openStart(page: Page, subjectName: string): Promise<void> {
  await page.goto('/quiz');
  await expect(page.getByRole('heading', { name: '出題範囲の選択' })).toBeVisible();
  await page.getByRole('button', { name: subjectName, exact: true }).click();
  await expect(treeItem(page, '科目全体')).toBeVisible();
}

async function openPlay(page: Page, subjectId: string): Promise<void> {
  await page.goto(`/quiz/play?subject=${subjectId}`);
}

async function waitSaved(page: Page): Promise<void> {
  await expect(nextButton(page)).toBeEnabled();
}

// 判定後の右端の列: 「？」と同じ 44px 幅で、正誤の記号（読み上げ用の文言）を持つ（5.9）
async function expectMark(page: Page, body: string, label: '正解' | '不正解'): Promise<void> {
  const cell = choiceItem(page, body).getByTestId('mark-cell');
  await expect(cell).toHaveText(label);
  const box = (await cell.boundingBox())!;
  expect(Math.round(box.width)).toBe(44);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function expectFocusRing(locator: Locator): Promise<void> {
  await expect(locator).toBeFocused();
  const s = await locator.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
  });
  expect(s.style).not.toBe('none');
  expect(s.width).toBeGreaterThanOrEqual(2);
}

// Tab を押し続けて target にフォーカスが届くことを確認する
async function tabTo(page: Page, target: Locator, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error('Tab でフォーカスが届きませんでした');
}

test.beforeEach(async ({ page }) => {
  await loginAsOwner(page);
});

test.describe('範囲選択から終了まで', () => {
  test('途中ノードの件数、0件で開始不可、未出題順の出題、各解答の表示、終了表示', async ({ page }) => {
    await openStart(page, flow.subject.name);

    // 科目全体は無効・削除を除く4問（1.1、1.3、1.8）
    await expect(page.getByText('出題対象 4 問（未出題 4 問）')).toBeVisible();

    // 途中ノード「中」は配下の葉を含み、重複なく3問（1.2、1.4）
    await treeItem(page, '親').click();
    await page.keyboard.press('ArrowRight');
    await expect(treeItem(page, '中')).toBeVisible();
    await treeItem(page, '空').click();
    await expect(page.getByText('この範囲には出題できる問題がありません')).toBeVisible();
    await expect(startButton(page)).toBeDisabled(); // 1.6

    await treeItem(page, '中').click();
    await expect(treeItem(page, '中')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('出題対象 3 問（未出題 3 問）')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`keyword=${flow.mid}`));
    await startButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/quiz/play\\?.*keyword=${flow.mid}`));

    // 問1（作成順で最初の未出題）: 判定前は印・解説・フラグなし、未出題の成績（2.1、5.7、6.3）
    await expect(page.getByRole('heading', { name: '問1', exact: true })).toBeVisible();
    await expect(statsBar(page)).toContainText('正答 0 / 出題 0（未出題）');
    await expect(page.getByText('問1の正解の解説')).toHaveCount(0);
    await expect(page.getByRole('region', { name: '解説' })).toHaveCount(0);
    await expect(nextButton(page)).toHaveCount(0); // 判定前は表示しない（5.8）

    // 正解（5.1、5.4〜5.6、6.1、6.2）
    await page.getByRole('button', { name: '問1の正解', exact: true }).click();
    const c1 = choiceItem(page, '問1の正解');
    await expect(c1).toHaveClass(/mark-correct/);
    await expect(c1).toHaveClass(/choice-selected/);
    await expect(c1.getByText('正解', { exact: true })).toBeAttached();
    await expect(choiceItem(page, '問1の誤答')).not.toHaveClass(/mark-/);
    await expect(page.getByRole('button', { name: /^推測で解答/ })).toHaveCount(0);
    await expectMark(page, '問1の正解', '正解');
    await expect(choiceItem(page, '問1の誤答').getByTestId('mark-cell')).toHaveText('');
    await expect(page.getByText('問1の正解の解説')).toBeVisible();
    await expect(page.getByText('問1の誤答の解説')).toBeVisible();
    const fb1 = page.getByRole('region', { name: '解説' });
    await expect(fb1.getByText('問1の全体解説')).toBeVisible();
    await expect(fb1.getByText('親 / 中', { exact: true })).toBeVisible();
    await expect(statsBar(page)).toContainText('正答 1 / 出題 1（100%）');
    await expect(page.getByRole('button', { name: '問1の誤答', exact: true })).toBeDisabled();
    await waitSaved(page);
    await expect(page.getByRole('region', { name: '問題フラグ' })).toBeVisible();
    await nextButton(page).click();

    // 問2: 誤答 → 選んだ誤答に ×、正解に ○（5.2、5.4）
    await expect(page.getByRole('heading', { name: '問2', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '問2の誤答', exact: true }).click();
    const w2 = choiceItem(page, '問2の誤答');
    await expect(w2).toHaveClass(/mark-incorrect/);
    await expect(w2).toHaveClass(/choice-selected/);
    await expect(w2.getByText('不正解', { exact: true })).toBeAttached();
    await expect(choiceItem(page, '問2の正解')).toHaveClass(/mark-correct/);
    await expect(page.getByRole('button', { name: /^推測で解答/ })).toHaveCount(0);
    await expectMark(page, '問2の誤答', '不正解');
    await expectMark(page, '問2の正解', '正解');
    await expect(page.getByRole('region', { name: '解説' }).getByText('親 / 中 / 葉', { exact: true })).toBeVisible();
    await expect(statsBar(page)).toContainText('正答 0 / 出題 1（0%）');
    await waitSaved(page);
    await nextButton(page).click();

    // 問3: 「？」エリアで正解を推測 → 正誤表示、2つのキーワードの階層パス、guessable が選択済み（4.2、4.4、4.6、7.3、7.7）
    await expect(page.getByRole('heading', { name: '問3', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '推測で解答: 問3の正解', exact: true }).click();
    await expect(choiceItem(page, '問3の正解')).toHaveClass(/mark-correct/);
    await expect(choiceItem(page, '問3の正解')).toHaveClass(/choice-selected/);
    const fb3 = page.getByRole('region', { name: '解説' });
    await expect(fb3.getByText('親 / 中', { exact: true })).toBeVisible();
    await expect(fb3.getByText('親 / 中 / 葉', { exact: true })).toBeVisible();
    await expect(statsBar(page)).toContainText('正答 1 / 出題 1（100%）');
    await waitSaved(page);
    await expect(page.getByRole('checkbox', { name: '知識がなくても推測で解ける' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '問う価値が低い' })).not.toBeChecked();
    expect(openFlags(flow.q.q3)).toEqual(['guessable']);
    await nextButton(page).click();

    // 全問解答で終了表示（2.5）
    await expect(page.getByText('3 問解答、正答 2 問')).toBeVisible();
    expect(answerCount(flow.q.q1) + answerCount(flow.q.q2) + answerCount(flow.q.q3)).toBe(3);

    // 範囲選択へ戻ると範囲が保たれ、未出題は0（10.6）
    await page.getByRole('link', { name: '範囲選択へ戻る' }).click();
    await expect(treeItem(page, '中')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('出題対象 3 問（未出題 0 問）')).toBeVisible();
  });

  test('「？」エリアで不正解なら guessable を選択済みにせず、記録もしない（4.4、7.7）', async ({ page }) => {
    await openPlay(page, guessWrongSubject.id);
    await expect(page.getByRole('heading', { name: '推問', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '推測で解答: 推問の誤答', exact: true }).click();
    await expect(choiceItem(page, '推問の誤答')).toHaveClass(/mark-incorrect/);
    await expect(choiceItem(page, '推問の正解')).toHaveClass(/mark-correct/);
    await expect(statsBar(page)).toContainText('正答 0 / 出題 1（0%）');
    await waitSaved(page);
    await expect(page.getByRole('region', { name: '問題フラグ' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '知識がなくても推測で解ける' })).not.toBeChecked();
    expect(openFlags(guessWrongQuestion)).toEqual([]);
    expect(answerCount(guessWrongQuestion)).toBe(1);
  });

  test('「わからない」の ○×、フラグの自動保存・空白コメント・次へ直前の入力・再読み込み後の選択済み・保存失敗と再試行', async ({
    page,
  }) => {
    let flagRequests = 0;
    page.on('request', (r) => {
      if (r.url().includes('/rest/v1/rpc/save_question_flags')) flagRequests++;
    });
    const flagsOf = () => expect.poll(() => openFlags(flagsQuestion));
    await openPlay(page, flagsSubject.id);
    await expect(page.getByRole('heading', { name: '旗問', exact: true })).toBeVisible();

    // 「わからない」: わからないの列に ×、正解の列に ○、「？」は消え、成績は 0 / 1（4.3、4.6、5.3、5.9、6.2）
    await page.getByRole('button', { name: 'わからない', exact: true }).click();
    const unknown = choiceItem(page, 'わからない');
    await expect(unknown).toHaveClass(/mark-incorrect/);
    await expect(unknown).toHaveClass(/choice-selected/);
    await expect(choiceItem(page, '旗問の正解')).toHaveClass(/mark-correct/);
    await expect(page.getByRole('button', { name: /^推測で解答/ })).toHaveCount(0);
    await expectMark(page, 'わからない', '不正解');
    await expectMark(page, '旗問の正解', '正解');
    await expect(choiceItem(page, '旗問の誤答').getByTestId('mark-cell')).toHaveText('');
    await expect(page.getByText('旗問の全体解説')).toBeVisible();
    await expect(page.getByRole('region', { name: '解説' }).getByText('フラグ語', { exact: true })).toBeVisible();
    await expect(statsBar(page)).toContainText('正答 0 / 出題 1（0%）');
    await waitSaved(page);

    // 保存ボタンはなく、チェックの操作だけで記録され、外すと消える（7.2、7.4、7.10）
    const form = page.getByRole('region', { name: '問題フラグ' });
    const lowValue = page.getByRole('checkbox', { name: '問う価値が低い' });
    const defective = page.getByRole('checkbox', { name: /^問題不備/ });
    const comment = page.getByLabel('疑義の内容（自由入力）');
    await expect(page.getByRole('button', { name: 'フラグを保存' })).toHaveCount(0);
    await expect(lowValue).not.toBeChecked();
    await lowValue.check();
    await flagsOf().toEqual(['low_value']);
    await defective.check();
    await flagsOf().toEqual(['defective', 'low_value']);
    await defective.uncheck();
    await flagsOf().toEqual(['low_value']);
    await expect(form.getByText('保存しました')).toBeVisible();

    // 自由入力は blur で記録され、同じ内容の再 blur では保存要求を出さない（7.5）
    await comment.fill('  選択肢が曖昧  ');
    await comment.blur();
    await flagsOf().toEqual(['comment:選択肢が曖昧', 'low_value']);
    const before = flagRequests;
    await comment.focus();
    await comment.blur();
    await defective.check(); // 次の保存要求を目印にして、再 blur の分が送られていないことを確かめる
    await flagsOf().toEqual(['comment:選択肢が曖昧', 'defective', 'low_value']);
    expect(flagRequests).toBe(before + 1);

    // 空白だけで blur するとコメントは消える（7.9）
    await comment.fill('  　 ');
    await comment.blur();
    await flagsOf().toEqual(['defective', 'low_value']);

    // 再読み込み後、同じ問題を解くと選択済みで表示される（7.3）
    await page.reload();
    await expect(page.getByRole('heading', { name: '旗問', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '旗問の正解', exact: true }).click();
    await expect(statsBar(page)).toContainText('正答 1 / 出題 2（50%）');
    await waitSaved(page);
    await expect(lowValue).toBeChecked();
    await expect(defective).toBeChecked();
    await expect(comment).toHaveValue('');

    // textarea にフォーカスしたまま「次へ」を押しても入力が記録されてから遷移する（7.5）
    await comment.fill('すぐ次へ');
    await expect(comment).toBeFocused();
    await nextButton(page).click();
    await expect(page.getByText(/^\d+ 問解答、正答 \d+ 問$/)).toBeVisible();
    expect(openFlags(flagsQuestion)).toEqual(['comment:すぐ次へ', 'defective', 'low_value']);

    // 保存の通信を1回だけ遮断: 入力は保持され、失敗と再試行が出て「次へ」で遷移しない。再試行で記録される（7.6）
    await page.reload();
    await expect(page.getByRole('heading', { name: '旗問', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '旗問の誤答', exact: true }).click();
    await waitSaved(page);
    await expect(defective).toBeChecked();
    await page.route(FLAGS_RPC, (route) => route.abort('failed'), { times: 1 });
    await defective.uncheck();
    const alert = form.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert.getByRole('button', { name: '再試行' })).toBeVisible();
    await expect(defective).not.toBeChecked();
    await expect(comment).toHaveValue('すぐ次へ');
    expect(openFlags(flagsQuestion)).toEqual(['comment:すぐ次へ', 'defective', 'low_value']);
    await nextButton(page).click();
    await expect(alert).toBeVisible();
    await expect(page.getByRole('heading', { name: '旗問', exact: true })).toBeVisible();
    await expect(page.getByText(/問解答、正答/)).toHaveCount(0);
    await alert.getByRole('button', { name: '再試行' }).click();
    await flagsOf().toEqual(['comment:すぐ次へ', 'low_value']);
    await expect(form.getByRole('alert')).toHaveCount(0);
    await nextButton(page).click();
    await expect(page.getByText(/^\d+ 問解答、正答 \d+ 問$/)).toBeVisible();
  });
});

test.describe('失敗と再試行', () => {
  test('候補の取得失敗と再試行、記録の失敗で次へ無効、再試行で1件だけ記録、終了で範囲選択に戻る', async ({ page }) => {
    // 候補の取得を遮断（10.5）
    await page.route(CANDIDATES_RPC, (route) => route.abort('failed'));
    await openPlay(page, retrySubject.id);
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await page.unroute(CANDIDATES_RPC);
    await page.getByRole('button', { name: '再試行' }).click();
    await expect(page.getByRole('heading', { name: '再問', exact: true })).toBeVisible();

    // 記録を遮断（3.3、3.5）
    let blocked = 0;
    await page.route(RECORD_RPC, (route) => {
      blocked++;
      return route.abort('failed');
    });
    await page.getByRole('button', { name: '再問の正解', exact: true }).click();
    await expect(page.getByText('解答を記録できませんでした')).toBeVisible();
    await expect(nextButton(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: '再問の誤答', exact: true })).toBeDisabled();
    expect(blocked).toBeGreaterThan(0);
    expect(answerCount(retryQuestion)).toBe(0);

    // 再試行で同じ冪等キーを送り、1件だけ記録される（3.4）
    await page.unroute(RECORD_RPC);
    await page.getByRole('button', { name: '再試行' }).click();
    await waitSaved(page);
    await expect(page.getByText('解答を記録できませんでした')).toHaveCount(0);
    expect(answerCount(retryQuestion)).toBe(1);

    // 終了で同じ範囲の範囲選択に戻り、記録済みの解答が残る（10.6）
    await page.getByRole('button', { name: '終了', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/quiz\\?subject=${retrySubject.id}`));
    await expect(page.getByRole('button', { name: retrySubject.name, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(treeItem(page, '科目全体')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('出題対象 1 問（未出題 0 問）')).toBeVisible();
    expect(answerCount(retryQuestion)).toBe(1);
  });
});

test.describe('レスポンシブ・キーボード・テーマ・導線', () => {
  test('横スクロールなし、「？」エリアと選択領域が 44px 以上で重ならず、同じ操作で解答できる', async ({ page }) => {
    await openStart(page, uiSubject.name);
    await expectNoHorizontalScroll(page);
    await startButton(page).click();
    await expect(page.getByRole('heading', { name: '表示問', exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);

    for (const body of ['表示問の正解', '表示問の誤答']) {
      const main = (await page.getByRole('button', { name: body, exact: true }).boundingBox())!;
      const guess = (await page.getByRole('button', { name: `推測で解答: ${body}`, exact: true }).boundingBox())!;
      for (const b of [main, guess]) {
        expect(b.width).toBeGreaterThanOrEqual(44);
        expect(b.height).toBeGreaterThanOrEqual(44);
      }
      // 選択領域は「？」エリアより左にあり、重ならない（4.6、10.3、10.4）
      expect(main.x + main.width).toBeLessThanOrEqual(guess.x);
    }
    const unknown = (await page.getByRole('button', { name: 'わからない', exact: true }).boundingBox())!;
    expect(unknown.height).toBeGreaterThanOrEqual(44);

    await page.getByRole('button', { name: '表示問の誤答', exact: true }).click();
    await waitSaved(page);
    await expectNoHorizontalScroll(page);
    for (const box of await page.getByRole('checkbox').all()) {
      const label = (await box.locator('xpath=ancestor::label').boundingBox())!;
      expect(label.height).toBeGreaterThanOrEqual(44);
    }
  });

  test('Tab で範囲選択・選択肢・「？」・次へに到達でき、フォーカス表示が見える', async ({ page }) => {
    await openStart(page, uiSubject.name);
    await tabTo(page, treeItem(page, '科目全体'));
    await expectFocusRing(treeItem(page, '科目全体'));
    await tabTo(page, startButton(page));
    await expectFocusRing(startButton(page));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '表示問', exact: true })).toBeVisible();

    const guess = page.getByRole('button', { name: '推測で解答: 表示問の正解', exact: true });
    await tabTo(page, page.getByRole('button', { name: '表示問の正解', exact: true }));
    await expectFocusRing(page.getByRole('button', { name: '表示問の正解', exact: true }));
    await page.keyboard.press('Tab');
    await expectFocusRing(guess);
    await tabTo(page, page.getByRole('button', { name: 'わからない', exact: true }));
    await expectFocusRing(page.getByRole('button', { name: 'わからない', exact: true }));
    await page.keyboard.press('Enter');
    await waitSaved(page);

    await tabTo(page, page.getByRole('checkbox', { name: '問う価値が低い' }));
    await expectFocusRing(page.getByRole('checkbox', { name: '問う価値が低い' }));
    await tabTo(page, nextButton(page));
    await expectFocusRing(nextButton(page));
  });

  test('ダークテーマでトークンの色が切り替わる', async ({ page }) => {
    const colors = async () =>
      page.evaluate(() => {
        const pick = (sel: string) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error(sel);
          const cs = getComputedStyle(el);
          return { bg: cs.backgroundColor, color: cs.color };
        };
        return {
          body: pick('body'),
          correct: pick('li.mark-correct'),
          incorrect: pick('li.mark-incorrect'),
          bgToken: getComputedStyle(document.documentElement).getPropertyValue('--c-bg').trim(),
        };
      });

    const judgeOnce = async () => {
      await openPlay(page, uiSubject.id);
      await expect(page.getByRole('heading', { name: '表示問', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '表示問の誤答', exact: true }).click();
      await expect(page.locator('li.mark-incorrect')).toHaveCount(1);
    };

    await page.emulateMedia({ colorScheme: 'light' });
    await judgeOnce();
    const light = await colors();
    await waitSaved(page);

    await page.emulateMedia({ colorScheme: 'dark' });
    await judgeOnce();
    const dark = await colors();
    await waitSaved(page);
    await expectNoHorizontalScroll(page);

    expect(light.bgToken).toBe('#ffffff');
    expect(dark.bgToken).toBe('#0c0a09');
    expect(dark.body.bg).toBe('rgb(12, 10, 9)');
    expect(dark.body.bg).not.toBe(light.body.bg);
    expect(dark.body.color).not.toBe(light.body.color);
    expect(dark.correct.bg).not.toBe(light.correct.bg);
    expect(dark.incorrect.bg).not.toBe(light.incorrect.bg);
    // 正解と不正解の色は区別できる
    expect(dark.correct.bg).not.toBe(dark.incorrect.bg);
  });

  test('学習区分の「出題」導線（PC はサイドナビ、モバイルは下部バー）から範囲選択を開ける', async ({
    page,
  }, testInfo) => {
    const navName = testInfo.project.name === 'desktop' ? 'サイドナビゲーション' : '学習ナビゲーション';
    const nav = page.getByRole('navigation', { name: navName, exact: true });
    await expect(nav).toBeVisible();
    await nav.getByRole('link', { name: '出題', exact: true }).click();
    await expect(page.getByRole('heading', { name: '出題範囲の選択' })).toBeVisible();
    await expect(page).toHaveURL(/\/quiz(\?|$)/);
    await expectNoHorizontalScroll(page);
  });

  test('判定後の「次へ」が判定直後も最下部までスクロール後も右下にあり、下部導線と自由入力欄に重ならない', async ({
    page,
  }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile';
    await openPlay(page, uiSubject.id);
    await expect(page.getByRole('heading', { name: '表示問', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '表示問の誤答', exact: true }).click();
    await waitSaved(page);
    const viewport = page.viewportSize()!;

    const expectDocked = async () => {
      const box = (await nextButton(page).boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      // ビューポート内で、右下の象限にある（5.10）
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(box.x + box.width / 2).toBeGreaterThan(viewport.width / 2);
      expect(box.y + box.height / 2).toBeGreaterThan(viewport.height / 2);
      if (mobile) {
        // モバイルは下部導線の上にある（5.11）
        const bar = (await page.getByRole('navigation', { name: '学習ナビゲーション', exact: true }).boundingBox())!;
        expect(box.y + box.height).toBeLessThan(bar.y);
      }
      return box;
    };

    // 判定直後
    await expectDocked();

    // 最下部までスクロールした後も同じ位置にあり、自由入力欄が「次へ」の上端より上に来る（5.11）
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect
      .poll(() =>
        page.evaluate(
          () => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1,
        ),
      )
      .toBe(true);
    const box = await expectDocked();
    const comment = (await page.getByRole('textbox', { name: '疑義の内容（自由入力）' }).boundingBox())!;
    expect(comment.y + comment.height).toBeLessThan(box.y);
  });

  test('PC 向けの幅では配置の切り替えを出さず、「？」は右端、「次へ」は右下（11.10）', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', '1280×800 で確認する');
    await openPlay(page, handSubject.id);
    const heading = page.getByRole('heading', { name: /^配置問[12]$/ });
    await expect(heading).toBeVisible();
    const stem = (await heading.textContent())!;
    await expect(page.getByRole('group', { name: '操作の配置', exact: true })).toHaveCount(0);
    const main = (await page.getByRole('button', { name: `${stem}の正解`, exact: true }).boundingBox())!;
    const guess = (await page.getByRole('button', { name: `推測で解答: ${stem}の正解`, exact: true }).boundingBox())!;
    expect(main.x + main.width).toBeLessThanOrEqual(guess.x);

    await page.getByRole('button', { name: `${stem}の誤答`, exact: true }).click();
    await waitSaved(page);
    await expect(page.getByRole('group', { name: '操作の配置', exact: true })).toHaveCount(0);
    const viewport = page.viewportSize()!;
    const box = (await nextButton(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    expect(box.x + box.width / 2).toBeGreaterThan(viewport.width / 2);
    expect(box.y + box.height / 2).toBeGreaterThan(viewport.height / 2);
  });

  test('右手用・左手用の切り替え: 「？」の列と「次へ」が左に寄り、次の問題でも保たれ、再読み込みと再開始で右手用に戻る', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', '390×844 で確認する');
    const toggle = page.getByRole('group', { name: '操作の配置', exact: true });
    const right = toggle.getByRole('button', { name: '右手用', exact: true });
    const left = toggle.getByRole('button', { name: '左手用', exact: true });
    const heading = page.getByRole('heading', { name: /^配置問[12]$/ });
    const currentStem = async () => (await heading.textContent())!;
    const guessSide = async (stem: string) => {
      const main = (await page.getByRole('button', { name: `${stem}の正解`, exact: true }).boundingBox())!;
      const guess = (await page.getByRole('button', { name: `推測で解答: ${stem}の正解`, exact: true }).boundingBox())!;
      return { main, guess };
    };

    // 開いた直後は右手用で、「？」は選択肢の右端（11.2、11.6）
    await openPlay(page, handSubject.id);
    await expect(heading).toBeVisible();
    await expect(right).toHaveAttribute('aria-pressed', 'true');
    await expect(left).toHaveAttribute('aria-pressed', 'false');
    let stem = await currentStem();
    let { main, guess } = await guessSide(stem);
    expect(main.x + main.width).toBeLessThanOrEqual(guess.x);

    // 左手用にすると「？」が選択領域の左に来る（11.3、11.4）
    await left.click();
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    await expect(right).toHaveAttribute('aria-pressed', 'false');
    ({ main, guess } = await guessSide(stem));
    expect(guess.x + guess.width).toBeLessThanOrEqual(main.x);

    // 判定後の「次へ」は左下にあり、下部導線の上にある（11.4、5.11）
    await page.getByRole('button', { name: `${stem}の誤答`, exact: true }).click();
    await waitSaved(page);
    const viewport = page.viewportSize()!;
    const expectDockedLeft = async () => {
      const box = (await nextButton(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(box.x + box.width / 2).toBeLessThan(viewport.width / 2);
      expect(box.y + box.height / 2).toBeGreaterThan(viewport.height / 2);
      const bar = (await page.getByRole('navigation', { name: '学習ナビゲーション', exact: true }).boundingBox())!;
      expect(box.y + box.height).toBeLessThan(bar.y);
      return box;
    };
    await expectDockedLeft();

    // 最下部までスクロールしても、自由入力欄が「次へ」の上端より上に来る（5.11）
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect
      .poll(() =>
        page.evaluate(
          () => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1,
        ),
      )
      .toBe(true);
    const box = await expectDockedLeft();
    const comment = (await page.getByRole('textbox', { name: '疑義の内容（自由入力）' }).boundingBox())!;
    expect(comment.y + comment.height).toBeLessThan(box.y);

    // 次の問題でも左手用のまま（11.7）
    await nextButton(page).click();
    await expect(heading).not.toHaveText(stem);
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    stem = await currentStem();
    ({ main, guess } = await guessSide(stem));
    expect(guess.x + guess.width).toBeLessThanOrEqual(main.x);

    // 再読み込みすると右手用に戻る（11.9）
    await page.reload();
    await expect(heading).toBeVisible();
    await expect(right).toHaveAttribute('aria-pressed', 'true');
    await expect(left).toHaveAttribute('aria-pressed', 'false');

    // 左手用にしてから終了し、出題をやり直すと右手用に戻る（11.9）
    await left.click();
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '終了', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/quiz\\?subject=${handSubject.id}`));
    await startButton(page).click();
    await expect(heading).toBeVisible();
    await expect(right).toHaveAttribute('aria-pressed', 'true');
    await expect(left).toHaveAttribute('aria-pressed', 'false');
  });

  test('成績表示の色分け: 判定前は正誤の文字がなく、正解で「○ 正解」、次へで消え、不正解で「× 不正解」、大きさと位置は変わらない', async ({
    page,
  }) => {
    const heading = page.getByRole('heading', { name: /^配置問[12]$/ });

    // 判定前は正誤の文字がない（12.4、12.6）
    await openPlay(page, handSubject.id);
    await expect(heading).toBeVisible();
    await expect(statsBar(page)).toBeVisible();
    await expect(statsBar(page)).not.toContainText('正解');
    const before = (await statsBar(page).boundingBox())!;

    // 正解すると成績表示の中に「○ 正解」が出て、大きさと位置は変わらない（12.1、12.5、12.8）
    let stem = (await heading.textContent())!;
    await page.getByRole('button', { name: `${stem}の正解`, exact: true }).click();
    await waitSaved(page);
    await expect(statsBar(page)).toContainText('○ 正解');
    const after = (await statsBar(page).boundingBox())!;
    expect(after.height).toBe(before.height);
    expect(after.y).toBe(before.y);

    // 次へで正誤の文字が消える（12.6）
    await nextButton(page).click();
    await expect(heading).not.toHaveText(stem);
    await expect(statsBar(page)).not.toContainText('正解');

    // 不正解すると「× 不正解」が出る（12.2、12.5）
    stem = (await heading.textContent())!;
    await page.getByRole('button', { name: `${stem}の誤答`, exact: true }).click();
    await waitSaved(page);
    await expect(statsBar(page)).toContainText('× 不正解');
  });
});

test.describe('キーボードショートカット', () => {
  test('1 で解答、Enter で次へ、Shift+2 で「？」エリアの解答、入力欄では無効、N で次へ、? で一覧、0 で「わからない」（13.1、13.2、13.4、13.6、13.9、13.11、13.12）', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'PC 向けの機能のため 1280×800 で確認する');
    const heading = (stem: string) => page.getByRole('heading', { name: stem, exact: true });
    const [k1, k2, k3] = keyQuestions as [string, string, string];

    // 表示順は無作為のため（14.1）、画面の n 番目の選択肢の本文を読み取ってから期待値を決める
    const nthChoice = async (n: number) => {
      const body = (await displayedChoices(page))[n - 1]!;
      return { body, correct: body.endsWith('の正解') };
    };

    // 鍵問1: 新しい問題では見出しにフォーカスがあり、1 で画面の1番目を通常の解答として判定する（13.1、14.5、14.6）
    await openPlay(page, keySubject.id);
    await expect(heading('鍵問1')).toBeFocused();
    await expect(nextButton(page)).toHaveCount(0);
    const first = await nthChoice(1);
    await page.keyboard.press('Digit1');
    await expect(choiceItem(page, first.body)).toHaveClass(first.correct ? /mark-correct/ : /mark-incorrect/);
    await expect(choiceItem(page, first.body)).toHaveClass(/choice-selected/);
    await expect(choiceItem(page, '鍵問1の正解')).toHaveClass(/mark-correct/);
    await expect(nextButton(page)).toBeVisible();
    await waitSaved(page);
    expect(answerKinds(k1)).toEqual([`normal:${first.correct}`]);
    expect(answeredBodies(k1)).toEqual([first.body]);

    // 判定後、操作できる要素にフォーカスがない状態の Enter で次の問題へ（13.6）
    await expect(heading('鍵問1')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(heading('鍵問2')).toBeVisible();

    // 鍵問2: Shift+2 で画面の2番目を「？」エリアの解答として判定する（13.2、14.5、14.6）
    await expect(heading('鍵問2')).toBeFocused();
    const second = await nthChoice(2);
    await page.keyboard.press('Shift+Digit2');
    await expect(choiceItem(page, second.body)).toHaveClass(second.correct ? /mark-correct/ : /mark-incorrect/);
    await expect(choiceItem(page, second.body)).toHaveClass(/choice-selected/);
    await expect(choiceItem(page, '鍵問2の正解')).toHaveClass(/mark-correct/);
    await waitSaved(page);
    const k2Kinds = [`guess:${second.correct}`];
    expect(answerKinds(k2)).toEqual(k2Kinds);
    expect(answeredBodies(k2)).toEqual([second.body]);

    // フラグの自由入力欄で n1 と入力しても、文字が入るだけで次へ進まない（13.12）
    const comment = page.getByLabel('疑義の内容（自由入力）');
    await comment.click();
    await page.keyboard.type('n1');
    await expect(comment).toHaveValue('n1');
    await expect(comment).toBeFocused();
    await expect(heading('鍵問2')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(answerKinds(k2)).toEqual(k2Kinds);

    // 見出しにフォーカスを移すと N で次の問題へ（13.6）。「？」エリアで正解した場合は guessable も記録される（7.7）
    await heading('鍵問2').focus();
    await page.keyboard.press('KeyN');
    await expect(heading('鍵問3')).toBeVisible();
    expect(openFlags(k2)).toEqual(second.correct ? ['comment:n1', 'guessable'] : ['comment:n1']);

    // 鍵問3: ? で一覧が開き、Escape で閉じて見出しにフォーカスが戻る（13.9、13.11）
    await expect(heading('鍵問3')).toBeFocused();
    await page.keyboard.press('?');
    const dialog = page.getByRole('dialog', { name: 'キーボードショートカット' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '閉じる' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(heading('鍵問3')).toBeFocused();
    expect(answerKinds(k3)).toEqual([]);

    // 0 で「わからない」を選択し、誤答として判定する（13.4）
    await page.keyboard.press('Digit0');
    const unknown = choiceItem(page, 'わからない');
    await expect(unknown).toHaveClass(/mark-incorrect/);
    await expect(unknown).toHaveClass(/choice-selected/);
    await expect(choiceItem(page, '鍵問3の正解')).toHaveClass(/mark-correct/);
    await waitSaved(page);
    expect(answerKinds(k3)).toEqual(['unknown:false']);
  });
});

test.describe('選択肢のシャッフル', () => {
  test('乱数を 0 に固定すると B、C、D、A の順で「わからない」が最後、1 で B を判定・記録し、判定後も並びと登録順は変わらない（14.1、14.3〜14.7）', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', '数字キーは PC 向けの機能のため 1280×800 で確認する');
    const body = (x: 'A' | 'B' | 'C' | 'D') => `並問の選択肢${x}`;
    const expected = [body('B'), body('C'), body('D'), body('A'), 'わからない'];

    // Fisher–Yates の各回で j = 0 になり、登録順 A〜D が B、C、D、A に並ぶ
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await openPlay(page, shuffleSubject.id);
    const heading = page.getByRole('heading', { name: '並問', exact: true });
    await expect(heading).toBeFocused();

    // 表示順は無作為に決めた順で、「わからない」は末尾（14.1、14.4）
    expect(await displayedChoices(page)).toEqual(expected);

    // 1 は画面の1番目の B を選び、正誤は位置ではなく選んだ選択肢で決まる（14.5、14.6）
    await page.keyboard.press('Digit1');
    await expect(choiceItem(page, body('B'))).toHaveClass(/mark-incorrect/);
    await expect(choiceItem(page, body('B'))).toHaveClass(/choice-selected/);
    await expect(choiceItem(page, body('A'))).toHaveClass(/mark-correct/);
    await expect(choiceItem(page, body('A'))).not.toHaveClass(/choice-selected/);
    await waitSaved(page);
    expect(answerKinds(shuffleQuestion)).toEqual(['normal:false']);
    expect(answeredBodies(shuffleQuestion)).toEqual([body('B')]);

    // 判定・解説の表示・フラグの操作の後も並びは変わらない（14.3）
    expect(await displayedChoices(page)).toEqual(expected);
    await page.getByRole('checkbox', { name: '問う価値が低い' }).check();
    await expect.poll(() => openFlags(shuffleQuestion)).toEqual(['low_value']);
    expect(await displayedChoices(page)).toEqual(expected);

    // 問題カタログに登録された順序（position 順）は A〜D のまま（14.7）
    expect(registeredBodies(shuffleQuestion)).toEqual([body('A'), body('B'), body('C'), body('D')]);
  });
});

test.describe('未ログイン', () => {
  test('範囲選択と解答画面はログイン画面へ遷移する', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: 'http://localhost:5173' });
    const page = await ctx.newPage();
    await page.goto('/quiz');
    await expect(loginHeading(page)).toBeVisible();
    await page.goto(`/quiz/play?subject=${uiSubject.id}`);
    await expect(loginHeading(page)).toBeVisible();
    await ctx.close();
  });
});

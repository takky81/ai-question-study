// 解答画面: 解いて次へ、記録失敗と再試行（同じ冪等キー）、出題対象外のスキップ、全問解答で終了表示、不正な範囲の置換遷移、
// 選択肢の表示順のシャッフル
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('./api', () => ({
  listQuizCandidates: vi.fn(),
  listSubjectKeywords: vi.fn(),
  getQuizQuestion: vi.fn(),
  recordAnswer: vi.fn(),
  listOpenFlags: vi.fn(),
  saveQuestionFlags: vi.fn(),
}));
// 選択肢の並べ替えは差し替える。既定は入力どおりの順（beforeEach で設定）にして、既存のテストの -c1／-c2 の前提を保つ
vi.mock('./choiceOrder', () => ({ shuffleChoices: vi.fn() }));

import * as api from './api';
import { shuffleChoices } from './choiceOrder';
import { QuizPlayPage } from './QuizPlayPage';
import type { AnswerResult, QuizCandidate, QuizChoice, QuizQuestion } from './types';

const m = vi.mocked(api);
const shuffle = vi.mocked(shuffleChoices);
const S1 = '11111111-1111-4111-8111-111111111111';
const Q1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const Q2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function cand(id: string, createdAt: string): QuizCandidate {
  return {
    questionId: id,
    createdAt,
    attemptCount: 0,
    correctCount: 0,
    correctRate: null,
    retention: null,
    lastAnsweredAt: null,
  };
}

function question(id: string, stem: string): QuizQuestion {
  return {
    id,
    subjectId: S1,
    kind: 'keyword',
    stem,
    explanation: `${stem}の解説`,
    keywordIds: [],
    choices: [
      { id: `${id}-c1`, body: `${stem}正解`, explanation: '', isCorrect: true },
      { id: `${id}-c2`, body: `${stem}誤り`, explanation: '', isCorrect: false },
    ],
    stats: { attemptCount: 0, correctCount: 0, correctRate: null, retention: null, lastAnsweredAt: null },
  };
}

function result(isCorrect: boolean, choice: string): AnswerResult {
  return {
    answerId: 'ans',
    isCorrect,
    correctChoiceId: choice,
    alreadyRecorded: false,
    attemptCount: 1,
    correctCount: isCorrect ? 1 : 0,
    correctRate: isCorrect ? 100 : 0,
    retention: 1,
    lastAnsweredAt: '2026-01-01T00:00:00Z',
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <p data-testid="loc">{loc.pathname + loc.search}</p>;
}

function renderPage(url = `/quiz/play?subject=${S1}`) {
  return render(
    <MemoryRouter initialEntries={['/quiz', url]} initialIndex={1}>
      <LocationProbe />
      <Routes>
        <Route path="/quiz" element={<p>範囲選択</p>} />
        <Route path="/quiz/play" element={<QuizPlayPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

let uuid = 0;
beforeEach(() => {
  vi.resetAllMocks();
  uuid = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () => `00000000-0000-4000-8000-00000000000${++uuid}` as `${string}-${string}-${string}-${string}-${string}`,
  );
  m.listQuizCandidates.mockResolvedValue([cand(Q1, '2026-01-01T00:00:00Z'), cand(Q2, '2026-01-02T00:00:00Z')]);
  m.listSubjectKeywords.mockResolvedValue([]);
  m.getQuizQuestion.mockImplementation(async (id) => (id === Q1 ? question(Q1, '問1') : question(Q2, '問2')));
  m.recordAnswer.mockImplementation(async (input) =>
    result(input.choiceId?.endsWith('c1') ?? false, `${input.questionId}-c1`),
  );
  m.listOpenFlags.mockResolvedValue({ flags: [], comment: null });
  m.saveQuestionFlags.mockResolvedValue();
  shuffle.mockImplementation((items) => [...items]);
});

async function firstStem(): Promise<string> {
  const h = await screen.findByRole('heading', { name: /^問[12]$/ });
  return h.textContent ?? '';
}

describe('QuizPlayPage', () => {
  it('問題を解いて次へ進み、全問解答で終了表示を出す', async () => {
    const user = userEvent.setup();
    renderPage();
    const s1 = await firstStem();
    await waitFor(() => expect(screen.getByRole('heading', { name: s1 })).toHaveFocus());
    // 判定前は「次へ」を表示しない（5.8）
    expect(screen.queryByRole('button', { name: '次へ' })).toBeNull();
    await user.click(screen.getByRole('button', { name: `${s1}正解` }));
    expect(await screen.findByText(`${s1}の解説`)).toBeInTheDocument();
    await screen.findByLabelText('問う価値が低い');
    const next = screen.getByRole('button', { name: '次へ' });
    await waitFor(() => expect(next).toBeEnabled());
    await user.click(next);

    const s2 = s1 === '問1' ? '問2' : '問1';
    await screen.findByRole('heading', { name: s2 });
    await user.click(screen.getByRole('button', { name: `${s2}誤り` }));
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: '次へ' }));

    expect(await screen.findByText(/2 問解答/)).toBeInTheDocument();
    expect(screen.getByText(/正答 1 問/)).toBeInTheDocument();
    expect(m.recordAnswer).toHaveBeenCalledTimes(2);
    expect(m.listOpenFlags).toHaveBeenCalledTimes(2);
  });

  it('「次へ」は判定後だけ表示して右下に固定し、末尾にスペーサーを置く。「次へ」は DOM 上で FlagForm の後にある（5.8、5.10、5.11、10.3）', async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    const s1 = await firstStem();
    const dock = () => screen.getByRole('button', { name: '次へ' }).parentElement as HTMLElement;
    const spacer = () => container.querySelector('[data-testid="next-dock-spacer"]');
    expect(screen.queryByRole('button', { name: '次へ' })).toBeNull();
    expect(spacer()).toBeNull();

    await user.click(screen.getByRole('button', { name: `${s1}正解` }));
    const flagInput = await screen.findByLabelText('問う価値が低い');
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    expect(dock()).toHaveClass(
      'fixed',
      'right-4',
      'bottom-[calc(4rem+env(safe-area-inset-bottom))]',
      'z-10',
      'lg:right-6',
      'lg:bottom-6',
    );
    expect(spacer()).toHaveAttribute('aria-hidden', 'true');
    expect(spacer()).toHaveClass('h-20');
    const next = screen.getByRole('button', { name: '次へ' });
    expect(flagInput.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: '終了' }).parentElement).not.toHaveClass('fixed');
  });

  it('記録失敗で失敗表示を出して次へを不可にし、再試行は同じ冪等キーで送る', async () => {
    const user = userEvent.setup();
    m.recordAnswer.mockRejectedValueOnce(new Error('network'));
    renderPage();
    const s1 = await firstStem();
    await user.click(screen.getByRole('button', { name: `${s1}正解` }));
    expect(await screen.findByText('解答を記録できませんでした')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '次へ' })).toBeDisabled();
    expect(screen.getByText(`${s1}の解説`)).toBeInTheDocument();
    expect(m.listOpenFlags).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '再試行' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    expect(m.recordAnswer).toHaveBeenCalledTimes(2);
    const [a, b] = m.recordAnswer.mock.calls.map((c) => c[0].clientAnswerId);
    expect(a).toBe(b);
    expect(screen.queryByText('解答を記録できませんでした')).not.toBeInTheDocument();
  });

  it('出題対象外になった問題を飛ばす', async () => {
    const user = userEvent.setup();
    m.getQuizQuestion.mockImplementation(async (id) => (id === Q1 ? null : question(Q2, '問2')));
    m.listQuizCandidates.mockResolvedValue([cand(Q1, '2026-01-01T00:00:00Z'), cand(Q2, '2026-01-02T00:00:00Z')]);
    renderPage();
    // Q1 が先でも後でも、表示されるのは Q2 だけで、解いたら終了
    await screen.findByRole('heading', { name: '問2' });
    await user.click(screen.getByRole('button', { name: '問2正解' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: '次へ' }));
    expect(await screen.findByText(/1 問解答/)).toBeInTheDocument();
  });

  it('候補の取得に失敗したら再試行で候補から取り直して出題する', async () => {
    const user = userEvent.setup();
    m.listQuizCandidates.mockRejectedValueOnce(new Error('候補の取得に失敗'));
    renderPage();
    expect(await screen.findByText('候補の取得に失敗')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '再試行' }));
    await firstStem();
    expect(m.listQuizCandidates).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('候補の取得に失敗')).not.toBeInTheDocument();
  });

  it('問題の取得に失敗したら再試行で同じ問題を取り直し、解答済みと集計を保つ', async () => {
    const user = userEvent.setup();
    renderPage();
    const s1 = await firstStem();
    await user.click(screen.getByRole('button', { name: `${s1}正解` }));
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    m.getQuizQuestion.mockRejectedValueOnce(new Error('問題の取得に失敗'));
    await user.click(screen.getByRole('button', { name: '次へ' }));
    expect(await screen.findByText('問題の取得に失敗')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '再試行' }));
    const s2 = s1 === '問1' ? '問2' : '問1';
    await screen.findByRole('heading', { name: s2 });
    const calls = m.getQuizQuestion.mock.calls.map((c) => c[0]);
    expect(calls[calls.length - 1]).toBe(calls[calls.length - 2]);
    expect(m.listQuizCandidates).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: `${s2}正解` }));
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: '次へ' }));
    expect(await screen.findByText(/2 問解答、正答 2 問/)).toBeInTheDocument();
  });

  it('終了ボタンで同じ範囲の範囲選択へ戻る', async () => {
    const user = userEvent.setup();
    renderPage();
    await firstStem();
    await user.click(screen.getByRole('button', { name: '終了' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(`/quiz?subject=${S1}`);
  });

  it('範囲が不正なら範囲選択へ置換遷移する', async () => {
    renderPage('/quiz/play?subject=bad');
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent(/^\/quiz$/));
    expect(m.listQuizCandidates).not.toHaveBeenCalled();
  });

  async function judgeFirst(user: ReturnType<typeof userEvent.setup>): Promise<string> {
    const s1 = await firstStem();
    await user.click(screen.getByRole('button', { name: `${s1}正解` }));
    await screen.findByLabelText('問う価値が低い');
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    return s1;
  }

  it('取得したフラグ（guessable を含む）で初期化し、判定前は保存しない', async () => {
    const user = userEvent.setup();
    m.listOpenFlags.mockResolvedValue({ flags: ['guessable'], comment: 'メモ' });
    renderPage();
    await firstStem();
    expect(m.saveQuestionFlags).not.toHaveBeenCalled();
    await judgeFirst(user);
    expect(screen.getByLabelText('知識がなくても推測で解ける')).toBeChecked();
    await user.click(screen.getByLabelText('問う価値が低い'));
    await waitFor(() => expect(m.saveQuestionFlags).toHaveBeenCalledTimes(1));
    const [qid, flags, comment] = m.saveQuestionFlags.mock.calls[0]!;
    expect(qid).toMatch(/^(aaaa|bbbb)/);
    expect([...flags].sort()).toEqual(['guessable', 'low_value']);
    expect(comment).toBe('メモ');
  });

  it('保存中に「次へ」を押すと保存完了後に遷移し、二重クリックで二重に進まない', async () => {
    const user = userEvent.setup();
    let resolveSave: () => void = () => {};
    m.saveQuestionFlags.mockImplementationOnce(() => new Promise<void>((r) => (resolveSave = r)));
    renderPage();
    const s1 = await judgeFirst(user);
    await user.click(screen.getByLabelText('問う価値が低い'));
    await waitFor(() => expect(m.saveQuestionFlags).toHaveBeenCalledTimes(1));
    const next = screen.getByRole('button', { name: '次へ' });
    expect(next).toBeEnabled();
    await user.click(next);
    await user.click(next);
    expect(screen.getByRole('heading', { name: s1 })).toBeInTheDocument();
    resolveSave();
    const s2 = s1 === '問1' ? '問2' : '問1';
    await screen.findByRole('heading', { name: s2 });
    // 二重クリックで2問目まで飛ばされず、2問目は未解答のまま（判定前なので「次へ」は表示されない）
    expect(screen.queryByRole('button', { name: '次へ' })).toBeNull();
    expect(m.getQuizQuestion).toHaveBeenCalledTimes(2);
  });

  it('textarea に入力して「次へ」を押すと、blur で確定したコメントを保存してから遷移する', async () => {
    const user = userEvent.setup();
    renderPage();
    const s1 = await judgeFirst(user);
    await user.type(screen.getByLabelText('疑義の内容（自由入力）'), '要確認');
    expect(m.saveQuestionFlags).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '次へ' }));
    const s2 = s1 === '問1' ? '問2' : '問1';
    await screen.findByRole('heading', { name: s2 });
    expect(m.saveQuestionFlags).toHaveBeenCalledTimes(1);
    expect(m.saveQuestionFlags.mock.calls[0]?.[2]).toBe('要確認');
  });

  it('保存失敗中は「次へ」「終了」で遷移せず、失敗表示が残り、再試行で保存できる', async () => {
    const user = userEvent.setup();
    m.saveQuestionFlags.mockRejectedValueOnce(new Error('フラグを保存できませんでした'));
    renderPage();
    const s1 = await judgeFirst(user);
    await user.click(screen.getByLabelText('問う価値が低い'));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: '次へ' }));
    await user.click(screen.getByRole('button', { name: '終了' }));
    expect(screen.getByRole('heading', { name: s1 })).toBeInTheDocument();
    expect(screen.getByTestId('loc')).toHaveTextContent(/^\/quiz\/play/);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('問う価値が低い')).toBeChecked();
    await user.click(screen.getByRole('button', { name: '再試行' }));
    await waitFor(() => expect(m.saveQuestionFlags).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '終了' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(`/quiz?subject=${S1}`);
  });
  it('配置は右手用で始まり、判定後に左手用へ切り替えても選択・正誤・フラグ入力・統計を保ち、「次へ」を左下へ移す。次の問題でも左手用のまま（11.1、11.2、11.5〜11.7、11.9、5.10、5.11）', async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    const s1 = await firstStem();
    // 初期値は右手用（11.2）
    expect(screen.getByRole('button', { name: '右手用' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '左手用' })).toHaveAttribute('aria-pressed', 'false');

    await judgeFirst(user);
    await user.click(screen.getByLabelText('問う価値が低い'));
    const marks = () =>
      [...container.querySelectorAll('[data-testid="mark-cell"]')].map((e) => `${e.textContent}|${e.innerHTML}`);
    const choiceButtons = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.textContent?.startsWith(s1))
        .map((b) => `${b.textContent}|${b.className}`);
    const stats = () => container.textContent?.match(/正答[^問]*/)?.[0];
    const beforeMarks = marks();
    const beforeChoices = choiceButtons();
    const statsText = stats();
    // 比較が空配列や undefined で素通りしないことを先に確かめる
    expect(beforeMarks.length).toBeGreaterThan(0);
    expect(beforeChoices.length).toBeGreaterThan(0);
    expect(statsText).toBeDefined();
    expect(screen.getByRole('button', { name: '次へ' }).parentElement).toHaveClass('right-4');

    await user.click(screen.getByRole('button', { name: '左手用' }));
    expect(screen.getByRole('button', { name: '左手用' })).toHaveAttribute('aria-pressed', 'true');
    const dock = screen.getByRole('button', { name: '次へ' }).parentElement as HTMLElement;
    expect(dock).toHaveClass('fixed', 'left-4', 'z-10', 'lg:left-6', 'lg:bottom-6');
    expect(dock).not.toHaveClass('right-4');
    expect(marks()).toEqual(beforeMarks);
    expect(choiceButtons()).toEqual(beforeChoices);
    expect(screen.getByLabelText('問う価値が低い')).toBeChecked();
    expect(stats()).toBe(statsText);
    expect(m.recordAnswer).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '次へ' }));
    const s2 = s1 === '問1' ? '問2' : '問1';
    await screen.findByRole('heading', { name: s2 });
    expect(screen.getByRole('button', { name: '左手用' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: `${s2}誤り` }));
    await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '次へ' }).parentElement).toHaveClass('left-4');
  });

  it('PC 向けの幅では配置の切り替えを出さず、右手用で表示する（11.10）', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q === '(min-width: 1024px)',
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
    try {
      const user = userEvent.setup();
      renderPage();
      await firstStem();
      expect(screen.queryByRole('group', { name: '操作の配置' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '左手用' })).not.toBeInTheDocument();
      await judgeFirst(user);
      expect(screen.getByRole('button', { name: '次へ' }).parentElement).toHaveClass('right-4');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('成績表示の正誤（12.3、12.5、12.6、12.9、4.4）', () => {
    it('正解の選択肢で「○ 正解」を出し、判定前と「次へ」の後は出さない', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      expect(screen.queryByText('○ 正解')).toBeNull();
      expect(screen.queryByText('× 不正解')).toBeNull();
      await user.click(screen.getByRole('button', { name: `${s1}正解` }));
      expect(await screen.findByText('○ 正解')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: '次へ' }));
      await screen.findByRole('heading', { name: s1 === '問1' ? '問2' : '問1' });
      expect(screen.queryByText('○ 正解')).toBeNull();
      expect(screen.queryByText('× 不正解')).toBeNull();
    });

    it('不正解の選択肢で「× 不正解」を出す', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      await user.click(screen.getByRole('button', { name: `${s1}誤り` }));
      expect(await screen.findByText('× 不正解')).toBeInTheDocument();
      expect(screen.queryByText('○ 正解')).toBeNull();
    });

    it('「わからない」で「× 不正解」を出す', async () => {
      const user = userEvent.setup();
      renderPage();
      await firstStem();
      await user.click(screen.getByRole('button', { name: /^わからない/ }));
      expect(await screen.findByText('× 不正解')).toBeInTheDocument();
    });

    it('「？」エリアで正解を選ぶと「○ 正解」を出す', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      await user.click(screen.getByRole('button', { name: `推測で解答: ${s1}正解` }));
      expect(await screen.findByText('○ 正解')).toBeInTheDocument();
    });

    it('左手用でも同じ「○ 正解」を出す', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      await user.click(screen.getByRole('button', { name: '左手用' }));
      await user.click(screen.getByRole('button', { name: `${s1}正解` }));
      expect(await screen.findByText('○ 正解')).toBeInTheDocument();
    });
  });

  describe('キーボードショートカット（13.1、13.2、13.4、13.6、13.7、13.10、13.12〜13.15）', () => {
    // フォーカスのある要素（なければ body）で keydown を起こす。戻り値は既定の動作を止めなかったとき true
    function press(init: { key: string; code?: string; shiftKey?: boolean }): boolean {
      const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
      return fireEvent.keyDown(target, init);
    }
    const other = (s: string) => (s === '問1' ? '問2' : '問1');
    const idOf = (s: string) => (s === '問1' ? Q1 : Q2);

    it('`1` で1番目の選択肢を通常の解答として記録し、既定の動作を止める（13.1）', async () => {
      renderPage();
      const s1 = await firstStem();
      await waitFor(() => expect(screen.getByRole('heading', { name: s1 })).toHaveFocus());
      expect(press({ key: '1', code: 'Digit1' })).toBe(false);
      await waitFor(() => expect(m.recordAnswer).toHaveBeenCalledTimes(1));
      expect(m.recordAnswer.mock.calls[0]?.[0]).toMatchObject({ choiceId: `${idOf(s1)}-c1`, kind: 'normal' });
      expect(await screen.findByText('○ 正解')).toBeInTheDocument();
    });

    it('`Shift`+`Digit2` で2番目の選択肢を「？」エリアの解答として記録する（`key` が配列で違っても同じ。13.2）', async () => {
      renderPage();
      const s1 = await firstStem();
      press({ key: '"', code: 'Digit2', shiftKey: true });
      await waitFor(() => expect(m.recordAnswer).toHaveBeenCalledTimes(1));
      expect(m.recordAnswer.mock.calls[0]?.[0]).toMatchObject({ choiceId: `${idOf(s1)}-c2`, kind: 'guess' });
    });

    it('`0` で「わからない」として記録する（13.4）', async () => {
      renderPage();
      await firstStem();
      press({ key: '0', code: 'Digit0' });
      await waitFor(() => expect(m.recordAnswer).toHaveBeenCalledTimes(1));
      expect(m.recordAnswer.mock.calls[0]?.[0]).toMatchObject({ choiceId: null, kind: 'unknown' });
      expect(await screen.findByText('× 不正解')).toBeInTheDocument();
    });

    it('記録中の `Enter` では進まず、記録後の `Enter`／`N` で次の問題になる（13.6、13.13）', async () => {
      let resolveRecord: (r: AnswerResult) => void = () => {};
      m.recordAnswer.mockImplementationOnce(() => new Promise<AnswerResult>((r) => (resolveRecord = r)));
      renderPage();
      const s1 = await firstStem();
      press({ key: '1', code: 'Digit1' });
      await screen.findByText('解答を記録中…');
      press({ key: 'Enter', code: 'Enter' });
      press({ key: 'n', code: 'KeyN' });
      await Promise.resolve();
      expect(screen.getByRole('heading', { name: s1 })).toBeInTheDocument();
      expect(m.getQuizQuestion).toHaveBeenCalledTimes(1);

      resolveRecord(result(true, `${idOf(s1)}-c1`));
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      press({ key: 'Enter', code: 'Enter' });
      const s2 = other(s1);
      await screen.findByRole('heading', { name: s2 });

      press({ key: '2', code: 'Digit2' });
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      press({ key: 'N', code: 'KeyN', shiftKey: true });
      expect(await screen.findByText(/2 問解答、正答 1 問/)).toBeInTheDocument();
    });

    it('クリックで無効になった選択肢ボタンが対象の `Enter` でも次へ進む（13.7）', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      const choice = screen.getByRole('button', { name: `${s1}正解` });
      await user.click(choice);
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      expect(choice).toBeDisabled();
      fireEvent.keyDown(choice, { key: 'Enter', code: 'Enter' });
      await screen.findByRole('heading', { name: other(s1) });
    });

    it('操作できる要素（フラグのチェックボックス）にフォーカスがあるときの `Enter` では進まない（13.7）', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await judgeFirst(user);
      const checkbox = screen.getByLabelText('問う価値が低い');
      expect(fireEvent.keyDown(checkbox, { key: 'Enter', code: 'Enter' })).toBe(true);
      await Promise.resolve();
      expect(screen.getByRole('heading', { name: s1 })).toBeInTheDocument();
    });

    it('フラグの自由入力欄で `n` や数字を入力しても解答・遷移せず、入力を妨げない（13.12）', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await judgeFirst(user);
      const textarea = screen.getByLabelText('疑義の内容（自由入力）');
      expect(fireEvent.keyDown(textarea, { key: 'n', code: 'KeyN' })).toBe(true);
      await user.type(textarea, 'n1N0');
      expect(textarea).toHaveValue('n1N0');
      expect(screen.getByRole('heading', { name: s1 })).toBeInTheDocument();
      expect(m.recordAnswer).toHaveBeenCalledTimes(1);
      expect(m.getQuizQuestion).toHaveBeenCalledTimes(1);
    });

    it('`?` で一覧が開き、`Escape` で閉じる。一覧の表示中の数字では解答しない（13.9、13.10）', async () => {
      renderPage();
      await firstStem();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(press({ key: '?', code: 'Slash', shiftKey: true })).toBe(false);
      expect(await screen.findByRole('dialog', { name: 'キーボードショートカット' })).toBeInTheDocument();
      press({ key: '1', code: 'Digit1' });
      press({ key: '0', code: 'Digit0' });
      await Promise.resolve();
      expect(m.recordAnswer).not.toHaveBeenCalled();
      press({ key: 'Escape', code: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // 閉じた後は解答できる
      press({ key: '1', code: 'Digit1' });
      await waitFor(() => expect(m.recordAnswer).toHaveBeenCalledTimes(1));
    });

    it('左手用でも同じキーで解答して次へ進む（13.14）', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      await user.click(screen.getByRole('button', { name: '左手用' }));
      screen.getByRole('heading', { name: s1 }).focus();
      press({ key: '"', code: 'Digit2', shiftKey: true });
      await waitFor(() => expect(m.recordAnswer).toHaveBeenCalledTimes(1));
      expect(m.recordAnswer.mock.calls[0]?.[0]).toMatchObject({ choiceId: `${idOf(s1)}-c2`, kind: 'guess' });
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      press({ key: 'Enter', code: 'Enter' });
      await screen.findByRole('heading', { name: other(s1) });
    });

    it('問題の取得中は数字で解答しない（13.15）', async () => {
      m.getQuizQuestion.mockImplementation(() => new Promise<QuizQuestion | null>(() => {}));
      renderPage();
      await screen.findByText('読み込み中…');
      press({ key: '1', code: 'Digit1' });
      press({ key: '0', code: 'Digit0' });
      await Promise.resolve();
      expect(m.recordAnswer).not.toHaveBeenCalled();
    });
  });
  describe('選択肢の表示順のシャッフル（14.1〜14.7）', () => {
    // 登録順（position 順）が A、B、C で、最後に登録した C が正解の問題
    function question3(id: string, stem: string): QuizQuestion {
      return {
        ...question(id, stem),
        choices: [
          { id: `${id}-a`, body: `${stem}A`, explanation: '', isCorrect: false },
          { id: `${id}-b`, body: `${stem}B`, explanation: '', isCorrect: false },
          { id: `${id}-c`, body: `${stem}C`, explanation: '', isCorrect: true },
        ],
      };
    }
    const idOf = (s: string) => (s === '問1' ? Q1 : Q2);
    // n 回目の並べ替えの呼び出しに渡された選択肢の ID（汎用関数の引数は unknown に推論されるため型を付ける）
    const shuffledIds = (n: number) => ((shuffle.mock.calls[n]?.[0] ?? []) as readonly QuizChoice[]).map((c) => c.id);
    // 選択肢の選択領域のボタン（「？」は本文を持たない）と「わからない」を、画面の順に本文で返す
    const shownChoices = (stem: string) =>
      screen
        .getAllByRole('button')
        .map((b) => b.textContent ?? '')
        .filter((t) => t.startsWith(stem) || t === 'わからない');
    function press(init: { key: string; code?: string; shiftKey?: boolean }): boolean {
      const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
      return fireEvent.keyDown(target, init);
    }

    beforeEach(() => {
      m.getQuizQuestion.mockImplementation(async (id) => (id === Q1 ? question3(Q1, '問1') : question3(Q2, '問2')));
      m.recordAnswer.mockImplementation(async (input) =>
        result(input.choiceId === `${input.questionId}-c`, `${input.questionId}-c`),
      );
      // 逆順を返す
      shuffle.mockImplementation((items) => [...items].reverse());
    });

    it('逆順に並べ替えると選択肢が逆順に並び「わからない」が最後で、`1` で最後に登録した選択肢を記録してそれに判定と ○ を付ける（14.1、14.4〜14.7）', async () => {
      const { container } = renderPage();
      const s1 = await firstStem();
      // 登録順の choices と Math.random を渡して1回だけ呼ぶ（14.1、14.7）
      expect(shuffle).toHaveBeenCalledTimes(1);
      expect(shuffledIds(0)).toEqual([`${idOf(s1)}-a`, `${idOf(s1)}-b`, `${idOf(s1)}-c`]);
      expect(shuffle.mock.calls[0]?.[1]).toBe(Math.random);
      expect(shownChoices(s1)).toEqual([`${s1}C`, `${s1}B`, `${s1}A`, 'わからない']);

      await waitFor(() => expect(screen.getByRole('heading', { name: s1 })).toHaveFocus());
      press({ key: '1', code: 'Digit1' });
      await waitFor(() => expect(m.recordAnswer).toHaveBeenCalledTimes(1));
      expect(m.recordAnswer.mock.calls[0]?.[0]).toMatchObject({ choiceId: `${idOf(s1)}-c`, kind: 'normal' });
      expect(await screen.findByText('○ 正解')).toBeInTheDocument();
      // ○ は画面の1番目（登録順の最後の C）に付き、ほかの選択肢には付かない
      const marks = [...container.querySelectorAll('[data-testid="mark-cell"]')].map((e) => e.textContent);
      expect(marks).toEqual(['正解', '', '']);
      const cItem = screen.getByRole('button', { name: `${s1}C` }).closest('li') as HTMLElement;
      expect(cItem).toHaveClass('choice-selected', 'mark-correct');
      // 判定後も並びが変わらない（14.3）
      expect(shownChoices(s1)).toEqual([`${s1}C`, `${s1}B`, `${s1}A`, 'わからない']);
      expect(shuffle).toHaveBeenCalledTimes(1);
    });

    it('記録の失敗と再試行の後も並びが変わらない（14.3）', async () => {
      const user = userEvent.setup();
      m.recordAnswer.mockRejectedValueOnce(new Error('network'));
      renderPage();
      const s1 = await firstStem();
      const order = [`${s1}C`, `${s1}B`, `${s1}A`, 'わからない'];
      await user.click(screen.getByRole('button', { name: `${s1}B` }));
      expect(await screen.findByText('解答を記録できませんでした')).toBeInTheDocument();
      expect(shownChoices(s1)).toEqual(order);
      await user.click(screen.getByRole('button', { name: '再試行' }));
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      expect(m.recordAnswer).toHaveBeenCalledTimes(2);
      expect(m.recordAnswer.mock.calls[1]?.[0]).toMatchObject({ choiceId: `${idOf(s1)}-b` });
      expect(await screen.findByText('× 不正解')).toBeInTheDocument();
      expect(shownChoices(s1)).toEqual(order);
      expect(shuffle).toHaveBeenCalledTimes(1);
    });

    it('フラグの操作・配置の切り替え・一覧の開閉の後も並びが変わらず、次の問題では登録順の choices で改めて呼ぶ（14.2、14.3）', async () => {
      const user = userEvent.setup();
      renderPage();
      const s1 = await firstStem();
      const order = [`${s1}C`, `${s1}B`, `${s1}A`, 'わからない'];
      await user.click(screen.getByRole('button', { name: `${s1}A` }));
      await screen.findByLabelText('問う価値が低い');
      await waitFor(() => expect(screen.getByRole('button', { name: '次へ' })).toBeEnabled());
      expect(shownChoices(s1)).toEqual(order);

      await user.click(screen.getByLabelText('問う価値が低い'));
      await waitFor(() => expect(m.saveQuestionFlags).toHaveBeenCalledTimes(1));
      expect(shownChoices(s1)).toEqual(order);

      await user.click(screen.getByRole('button', { name: '左手用' }));
      expect(screen.getByRole('button', { name: '左手用' })).toHaveAttribute('aria-pressed', 'true');
      expect(shownChoices(s1)).toEqual(order);

      screen.getByRole('heading', { name: s1 }).focus();
      press({ key: '?', code: 'Slash', shiftKey: true });
      expect(await screen.findByRole('dialog', { name: 'キーボードショートカット' })).toBeInTheDocument();
      press({ key: 'Escape', code: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(shownChoices(s1)).toEqual(order);
      expect(shuffle).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: '次へ' }));
      const s2 = s1 === '問1' ? '問2' : '問1';
      await screen.findByRole('heading', { name: s2 });
      expect(shuffle).toHaveBeenCalledTimes(2);
      expect(shuffledIds(1)).toEqual([`${idOf(s2)}-a`, `${idOf(s2)}-b`, `${idOf(s2)}-c`]);
      expect(shownChoices(s2)).toEqual([`${s2}C`, `${s2}B`, `${s2}A`, 'わからない']);
    });
  });
});

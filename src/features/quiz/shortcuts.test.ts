import { describe, expect, it } from 'vitest';
import {
  resolveShortcut,
  SHORTCUT_HELP,
  type ShortcutContext,
  type ShortcutKeyInput,
  type ShortcutTarget,
} from './shortcuts';

function key(k: string, code: string, extra: Partial<ShortcutKeyInput> = {}): ShortcutKeyInput {
  return {
    key: k,
    code,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    repeat: false,
    ...extra,
  };
}

const body: ShortcutTarget = { editable: false, interactive: false };
const button: ShortcutTarget = { editable: false, interactive: true };
const textField: ShortcutTarget = { editable: true, interactive: true };

const answering: ShortcutContext = { phase: 'answering', choiceCount: 4, helpOpen: false };
const judged: ShortcutContext = { phase: 'judged', choiceCount: 4, helpOpen: false };

describe('resolveShortcut: 判定前の数字（13.1〜13.5）', () => {
  it.each([1, 2, 3, 4])('Digit%i で n 番目を通常の解答にする', (n) => {
    expect(resolveShortcut(key(String(n), `Digit${n}`), body, answering)).toEqual({
      type: 'answer',
      kind: 'normal',
      index: n,
    });
  });

  it('Digit1〜Digit9 は選択肢が9個あればすべて解答になる', () => {
    const nine: ShortcutContext = { ...answering, choiceCount: 9 };
    for (let n = 1; n <= 9; n += 1) {
      expect(resolveShortcut(key(String(n), `Digit${n}`), body, nine)).toEqual({ type: 'answer', kind: 'normal', index: n });
    }
  });

  it('Numpad1 は通常の解答にする', () => {
    expect(resolveShortcut(key('1', 'Numpad1'), body, answering)).toEqual({ type: 'answer', kind: 'normal', index: 1 });
  });

  it.each(['"', '@', '2'])('Shift+Digit2 は key が %s でも「？」エリアの2番目にする（13.3）', (k) => {
    expect(resolveShortcut(key(k, 'Digit2', { shiftKey: true }), body, answering)).toEqual({
      type: 'answer',
      kind: 'guess',
      index: 2,
    });
  });

  it('Shift+Numpad2 は何もしない', () => {
    expect(resolveShortcut(key('ArrowDown', 'Numpad2', { shiftKey: true }), body, answering)).toBeNull();
  });

  it.each([
    ['0', 'Digit0'],
    ['0', 'Numpad0'],
  ])('%s（%s）で「わからない」にする（13.4）', (k, code) => {
    expect(resolveShortcut(key(k, code), body, answering)).toEqual({ type: 'unknown' });
  });

  it('Shift+Digit0 は何もしない', () => {
    expect(resolveShortcut(key('=', 'Digit0', { shiftKey: true }), body, answering)).toBeNull();
  });

  it('選択肢の数を超える数字は何もしない（13.5）', () => {
    expect(resolveShortcut(key('5', 'Digit5'), body, answering)).toBeNull();
    expect(resolveShortcut(key('%', 'Digit5', { shiftKey: true }), body, answering)).toBeNull();
    expect(resolveShortcut(key('9', 'Numpad9'), body, answering)).toBeNull();
  });

  it('判定前の Enter と N は何もしない', () => {
    expect(resolveShortcut(key('Enter', 'Enter'), body, answering)).toBeNull();
    expect(resolveShortcut(key('n', 'KeyN'), body, answering)).toBeNull();
  });

  it('ボタンにフォーカスがあっても数字は解答になる', () => {
    expect(resolveShortcut(key('1', 'Digit1'), button, answering)).toEqual({ type: 'answer', kind: 'normal', index: 1 });
  });
});

describe('resolveShortcut: 判定後（13.6〜13.8）', () => {
  it('操作できる要素にフォーカスがないときの Enter で次へ', () => {
    expect(resolveShortcut(key('Enter', 'Enter'), body, judged)).toEqual({ type: 'next' });
  });

  it.each(['n', 'N'])('%s で次へ', (k) => {
    expect(resolveShortcut(key(k, 'KeyN', { shiftKey: k === 'N' }), body, judged)).toEqual({ type: 'next' });
  });

  it('操作できる要素での Enter は何もしないが N は次へ（13.7）', () => {
    expect(resolveShortcut(key('Enter', 'NumpadEnter'), button, judged)).toBeNull();
    expect(resolveShortcut(key('Enter', 'Enter'), button, judged)).toBeNull();
    expect(resolveShortcut(key('n', 'KeyN'), button, judged)).toEqual({ type: 'next' });
  });

  it('無効になった選択肢ボタンが対象のとき（interactive に含めない）の Enter は次へ', () => {
    // useQuizShortcuts は disabled の要素を interactive に含めないため、target は操作できない要素になる
    const disabledButton: ShortcutTarget = { editable: false, interactive: false };
    expect(resolveShortcut(key('Enter', 'Enter'), disabledButton, judged)).toEqual({ type: 'next' });
  });

  it('判定後の数字は解答にならない（13.8）', () => {
    expect(resolveShortcut(key('1', 'Digit1'), body, judged)).toBeNull();
    expect(resolveShortcut(key('!', 'Digit1', { shiftKey: true }), body, judged)).toBeNull();
    expect(resolveShortcut(key('0', 'Digit0'), body, judged)).toBeNull();
    expect(resolveShortcut(key('1', 'Numpad1'), body, judged)).toBeNull();
  });
});

describe('resolveShortcut: 一覧（13.9、13.10）', () => {
  it('? で一覧を開閉する', () => {
    expect(resolveShortcut(key('?', 'Slash', { shiftKey: true }), body, answering)).toEqual({ type: 'toggleHelp' });
    expect(resolveShortcut(key('?', 'Minus', { shiftKey: true }), body, judged)).toEqual({ type: 'toggleHelp' });
  });

  it('一覧の表示中は ? と Escape だけ閉じる操作になり、ほかは何もしない', () => {
    for (const phase of ['answering', 'judged'] as const) {
      const open: ShortcutContext = { phase, choiceCount: 4, helpOpen: true };
      expect(resolveShortcut(key('?', 'Slash', { shiftKey: true }), body, open)).toEqual({ type: 'closeHelp' });
      expect(resolveShortcut(key('Escape', 'Escape'), body, open)).toEqual({ type: 'closeHelp' });
      expect(resolveShortcut(key('1', 'Digit1'), body, open)).toBeNull();
      expect(resolveShortcut(key('"', 'Digit2', { shiftKey: true }), body, open)).toBeNull();
      expect(resolveShortcut(key('0', 'Digit0'), body, open)).toBeNull();
      expect(resolveShortcut(key('Enter', 'Enter'), body, open)).toBeNull();
      expect(resolveShortcut(key('n', 'KeyN'), body, open)).toBeNull();
    }
  });

  it('一覧を閉じている間の Escape は何もしない', () => {
    expect(resolveShortcut(key('Escape', 'Escape'), body, answering)).toBeNull();
  });
});

describe('resolveShortcut: 除外（13.12）', () => {
  const cases: [string, ShortcutKeyInput][] = [
    ['ctrlKey', key('1', 'Digit1', { ctrlKey: true })],
    ['altKey', key('1', 'Digit1', { altKey: true })],
    ['metaKey', key('1', 'Digit1', { metaKey: true })],
    ['isComposing', key('1', 'Digit1', { isComposing: true })],
    ['repeat', key('1', 'Digit1', { repeat: true })],
  ];

  it.each(cases)('%s のときは数字も ? も何もしない', (_, input) => {
    expect(resolveShortcut(input, body, answering)).toBeNull();
    expect(resolveShortcut({ ...input, key: '?', code: 'Slash', shiftKey: true }, body, answering)).toBeNull();
  });

  it('判定後の修飾キー付きの Enter・N は何もしない', () => {
    expect(resolveShortcut(key('Enter', 'Enter', { ctrlKey: true }), body, judged)).toBeNull();
    expect(resolveShortcut(key('n', 'KeyN', { metaKey: true }), body, judged)).toBeNull();
    expect(resolveShortcut(key('Enter', 'Enter', { isComposing: true }), body, judged)).toBeNull();
  });

  it('文字の入力欄では数字・N・Enter・? は何もしない', () => {
    expect(resolveShortcut(key('1', 'Digit1'), textField, answering)).toBeNull();
    expect(resolveShortcut(key('0', 'Digit0'), textField, answering)).toBeNull();
    expect(resolveShortcut(key('n', 'KeyN'), textField, judged)).toBeNull();
    expect(resolveShortcut(key('Enter', 'Enter'), textField, judged)).toBeNull();
    expect(resolveShortcut(key('?', 'Slash', { shiftKey: true }), textField, answering)).toBeNull();
  });

  it('一覧の表示中でも入力欄・修飾キーでは閉じない', () => {
    const open: ShortcutContext = { ...answering, helpOpen: true };
    expect(resolveShortcut(key('Escape', 'Escape'), textField, open)).toBeNull();
    expect(resolveShortcut(key('?', 'Slash', { shiftKey: true, ctrlKey: true }), body, open)).toBeNull();
  });
});

describe('resolveShortcut: 問題を表示していない間（13.15）', () => {
  it.each(['loading', 'error', 'finished'] as const)('%s では数字・0・Enter・N は何もしないが ? は有効', (phase) => {
    const ctx: ShortcutContext = { phase, choiceCount: 4, helpOpen: false };
    expect(resolveShortcut(key('1', 'Digit1'), body, ctx)).toBeNull();
    expect(resolveShortcut(key('"', 'Digit2', { shiftKey: true }), body, ctx)).toBeNull();
    expect(resolveShortcut(key('0', 'Digit0'), body, ctx)).toBeNull();
    expect(resolveShortcut(key('Enter', 'Enter'), body, ctx)).toBeNull();
    expect(resolveShortcut(key('n', 'KeyN'), body, ctx)).toBeNull();
    expect(resolveShortcut(key('?', 'Slash', { shiftKey: true }), body, ctx)).toEqual({ type: 'toggleHelp' });
  });
});

describe('SHORTCUT_HELP', () => {
  it('キー・動作・有効な状態の3列で、要件のショートカットをすべて持つ', () => {
    expect(SHORTCUT_HELP.map((row) => row.keys)).toEqual([
      '1〜9',
      'Shift + 1〜9',
      '0',
      'Enter または N',
      '?',
    ]);
    expect(SHORTCUT_HELP.map((row) => row.when)).toEqual(['判定前', '判定前', '判定前', '判定後', 'いつでも']);
    for (const row of SHORTCUT_HELP) {
      expect(row.description.length).toBeGreaterThan(0);
    }
  });
});

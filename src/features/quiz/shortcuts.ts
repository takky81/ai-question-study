// 解答画面のキーボードショートカット（純粋関数、DOM に依存しない）。キー入力を解答画面の操作に変換する規則と、
// `?` で開く一覧の内容を持つ（13.1〜13.10、13.12、13.14、13.15）。配置や画面の幅は入力に含めず、同じキーで同じ操作になる（13.14）。
import type { SessionState } from './session';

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

// 数字はキーの位置（code）で判定する。Shift で入力される文字は配列によって変わるため（13.3）。
function digitOf(code: string, shiftKey: boolean): number | null {
  const row = /^Digit([0-9])$/.exec(code);
  if (row) return Number(row[1]);
  // テンキーは Shift で別のキー（矢印など）になるため、Shift なしだけを数字として扱う
  const pad = /^Numpad([0-9])$/.exec(code);
  if (pad && !shiftKey) return Number(pad[1]);
  return null;
}

export function resolveShortcut(
  input: ShortcutKeyInput,
  target: ShortcutTarget,
  context: ShortcutContext,
): ShortcutAction | null {
  // 1. 修飾キー・変換中・自動リピート・文字の入力欄では受け付けない（13.12）
  if (input.ctrlKey || input.altKey || input.metaKey || input.isComposing || input.repeat || target.editable) {
    return null;
  }
  // 2. 一覧の表示中は閉じる操作だけ（13.9、13.10）
  if (context.helpOpen) {
    return input.key === '?' || input.key === 'Escape' ? { type: 'closeHelp' } : null;
  }
  // 3. `?` は押すキーが配列によって違うため、入力された文字で判定する（13.9）
  if (input.key === '?') return { type: 'toggleHelp' };
  // 4. 判定前: 数字で解答（13.1〜13.5）
  if (context.phase === 'answering') {
    const digit = digitOf(input.code, input.shiftKey);
    if (digit === null) return null;
    if (digit === 0) return input.shiftKey ? null : { type: 'unknown' };
    if (digit > context.choiceCount) return null;
    return { type: 'answer', kind: input.shiftKey ? 'guess' : 'normal', index: digit };
  }
  // 5. 判定後: Enter（操作できる要素にフォーカスがないとき）と N で次へ。数字は受け付けない（13.6〜13.8）
  if (context.phase === 'judged') {
    if (input.key === 'n' || input.key === 'N') return { type: 'next' };
    if (input.key === 'Enter' && !target.interactive) return { type: 'next' };
    return null;
  }
  // 6. 問題を表示していない間は解答と次へを受け付けない（13.15）
  return null;
}

// 一覧の表示の正本（ShortcutHelpDialog はこれを表にするだけ）
export const SHORTCUT_HELP: readonly { keys: string; description: string; when: string }[] = [
  { keys: '1〜9', description: '表示している順で n 番目の選択肢を選ぶ', when: '判定前' },
  { keys: 'Shift + 1〜9', description: 'n 番目の選択肢を「？」エリアで選ぶ', when: '判定前' },
  { keys: '0', description: '「わからない」を選ぶ', when: '判定前' },
  { keys: 'Enter または N', description: '次の問題へ進む', when: '判定後' },
  { keys: '?', description: 'この一覧を開く／閉じる（Esc でも閉じる）', when: 'いつでも' },
];

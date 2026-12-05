// 解答画面のキーボードショートカットの購読（13.7、13.12）。document の keydown を解答画面のマウント中だけ1回登録し、
// 最新の状態とハンドラは ref で参照する（解答のたびに付け外ししない）。操作に変換できたときだけ既定の動作を止める。
import { useEffect, useLayoutEffect, useRef } from 'react';

import { resolveShortcut, type ShortcutAction, type ShortcutContext, type ShortcutTarget } from './shortcuts';

// 文字を入力しない input の type。これ以外の input は文字の入力欄として扱う（13.12）
const NON_TEXT_INPUT_TYPES = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file']);

// Enter で既定の操作がある要素（13.7）
const INTERACTIVE_SELECTOR = 'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"]';

function isEditable(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

// 無効な要素は操作できる要素に含めない。マウスで押した選択肢は判定後に disabled になるが、
// ブラウザによっては event.target がそのボタンのまま届くため、含めると Enter で次へ進めなくなる（13.7）
function isDisabled(el: Element): boolean {
  return el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';
}

export function toShortcutTarget(target: EventTarget | null): ShortcutTarget {
  if (!(target instanceof Element)) return { editable: false, interactive: false };
  const editable = isEditable(target);
  const control = target.closest(INTERACTIVE_SELECTOR);
  const interactive = editable || (control !== null && !isDisabled(control));
  return { editable, interactive };
}

export function useQuizShortcuts(context: ShortcutContext, onAction: (a: ShortcutAction) => void): void {
  const contextRef = useRef(context);
  const onActionRef = useRef(onAction);
  // 描画のたびに最新の状態とハンドラを ref へ反映する
  useLayoutEffect(() => {
    contextRef.current = context;
    onActionRef.current = onAction;
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const action = resolveShortcut(
        {
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          // 日本語入力の変換中（keyCode 229 は isComposing を持たないブラウザ向け）（13.12）
          isComposing: event.isComposing || event.keyCode === 229,
          repeat: event.repeat,
        },
        toShortcutTarget(event.target),
        contextRef.current,
      );
      // 変換できないキーは何もしない（ブラウザ・入力欄の動作を妨げない。13.12）
      if (action === null) return;
      event.preventDefault();
      onActionRef.current(action);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
}

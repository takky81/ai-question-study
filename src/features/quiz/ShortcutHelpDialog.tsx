// 解答画面のキーボードショートカットの一覧（`?` で開閉する `<dialog>` のモーダル）。SHORTCUT_HELP を表にするだけで、
// 開いたときは「閉じる」にフォーカスし、閉じたときは開く前の要素へフォーカスを戻す（13.9、13.11）。
// catalog の ConfirmDialog と同じ方式だが、依存方向を守るため catalog の部品は import しない。
import { useEffect, useId, useRef, type ReactElement } from 'react';

import { SHORTCUT_HELP } from './shortcuts';

type Props = {
  open: boolean;
  onClose: () => void;
};

export function ShortcutHelpDialog({ open, onClose }: Props): ReactElement | null {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // 開く前の位置を覚えておき、閉じたら戻す（13.11）
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      // jsdom など showModal がない環境では open 属性で表示する
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    closeRef.current?.focus();
    return () => {
      if (dialog?.open && typeof dialog.close === 'function') dialog.close();
      previous?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded border border-border bg-bg p-4 text-text backdrop:bg-black/40"
      onCancel={(e) => {
        // ブラウザ既定の close ではなく親の状態で閉じる（?／Esc は document の購読側の closeHelp でも閉じる）
        e.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId} className="text-lg font-bold break-words">
        キーボードショートカット
      </h2>
      <table className="mt-3 w-full table-fixed border-collapse text-left text-sm break-words">
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="w-[30%] py-1 pr-2 font-bold">
              キー
            </th>
            <th scope="col" className="py-1 pr-2 font-bold">
              動作
            </th>
            <th scope="col" className="w-[22%] py-1 font-bold">
              有効な状態
            </th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUT_HELP.map((item) => (
            <tr key={item.keys} className="border-b border-border align-top">
              <td className="py-1 pr-2 font-mono">{item.keys}</td>
              <td className="py-1 pr-2">{item.description}</td>
              <td className="py-1">{item.when}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-4 flex justify-end">
        <button
          ref={closeRef}
          type="button"
          className="tap-target focus-ring rounded border border-border px-4"
          onClick={onClose}
        >
          閉じる
        </button>
      </div>
    </dialog>
  );
}

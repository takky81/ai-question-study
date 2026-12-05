// ショートカットの一覧: 見出しと全行の表示、「閉じる」への初期フォーカス、閉じる操作、フォーカスの復帰（13.9、13.11）
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ShortcutHelpDialog } from './ShortcutHelpDialog';
import { SHORTCUT_HELP } from './shortcuts';

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        開く
      </button>
      <ShortcutHelpDialog
        open={open}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
      />
    </>
  );
}

describe('ShortcutHelpDialog', () => {
  it('open が偽のときは何も表示しない', () => {
    render(<ShortcutHelpDialog open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('開くと見出しと SHORTCUT_HELP の全行を表で表示し、「閉じる」にフォーカスがある', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: '開く' }));
    const dialog = screen.getByRole('dialog', { name: 'キーボードショートカット' });
    expect(within(dialog).getByRole('heading', { name: 'キーボードショートカット' })).toBeInTheDocument();
    const table = within(dialog).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'キー',
      '動作',
      '有効な状態',
    ]);
    const rows = within(table).getAllByRole('row').slice(1); // 見出し行を除く
    expect(rows).toHaveLength(SHORTCUT_HELP.length);
    expect(
      rows.map((row) => within(row).getAllByRole('cell').map((c) => c.textContent)),
    ).toEqual(SHORTCUT_HELP.map((item) => [item.keys, item.description, item.when]));
    expect(within(dialog).getByRole('button', { name: '閉じる' })).toHaveFocus();
  });

  it('「閉じる」で onClose を呼び、開く前の要素へフォーカスを戻す', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole('button', { name: '開く' });
    await user.click(opener);
    await user.click(screen.getByRole('button', { name: '閉じる' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('dialog の cancel イベント（ブラウザの Esc）は既定の動作を止めて onClose を呼ぶ', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: '開く' }));
    const dialog = screen.getByRole('dialog', { name: 'キーボードショートカット' });
    const notCanceled = fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(notCanceled).toBe(false); // preventDefault された
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('スマートフォンの幅で横にはみ出さない幅と折り返しの指定を持つ', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: '開く' }));
    const dialog = screen.getByRole('dialog', { name: 'キーボードショートカット' });
    expect(dialog.className).toContain('w-[min(32rem,calc(100vw-2rem))]');
    expect(within(dialog).getByRole('table').className).toContain('break-words');
  });
});

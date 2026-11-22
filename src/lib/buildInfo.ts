// vite.config.ts（Node 側）からも読むため、ブラウザ依存を持たない純粋関数にする。

/** ヘッダーに表示するビルド情報。 */
export type BuildInfo = { label: string; commit: string };

/** ビルド日時を日本時間の `YYYY.MM.DD HH:mm` 形式にする（CI は UTC で動くため時差を明示する）。 */
export function formatBuildTime(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}.${parts.month}.${parts.day} ${parts.hour}:${parts.minute}`;
}

/** ビルド日時とコミットの短縮ハッシュからビルド情報を作る。ハッシュが取れないときは `unknown`。 */
export function createBuildInfo(input: { now: Date; commit?: string }): BuildInfo {
  const commit = input.commit?.trim().slice(0, 7);
  return { label: formatBuildTime(input.now), commit: commit ? commit : 'unknown' };
}

// 出題時の選択肢の表示順を決める純粋関数（Requirement 14）。
// 表示のためだけの順序で、問題カタログに登録された順序は変えない（14.7）。

// items を並べ替えた新しい配列を返す。items は変更しない。
// random は [0, 1) の値を返す関数。Fisher–Yates で、random が一様ならすべての並び順が等しい確率になる（14.1）。
export function shuffleChoices<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i >= 1; i -= 1) {
    // random() が 1 以上を返しても範囲外を参照しないよう、j は i を上限に丸める
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    // 0 <= j <= i < length のため、どちらの添字も範囲内
    const picked = result[j]!;
    result[j] = result[i]!;
    result[i] = picked;
  }
  return result;
}

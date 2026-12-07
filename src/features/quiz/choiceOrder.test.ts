import { describe, expect, it } from 'vitest';
import { shuffleChoices } from './choiceOrder';

// 渡した値を順に返す乱数関数を作る。足りなくなったらテストを失敗させる。
function sequence(values: readonly number[]): () => number {
  let index = 0;
  return () => {
    if (index >= values.length) throw new Error('乱数列が足りない');
    const value = values[index]!;
    index += 1;
    return value;
  };
}

describe('shuffleChoices', () => {
  it('4 件に 24 通りの乱数列を与えると、24 通りの異なる並びがちょうど1回ずつ返る', () => {
    const items = ['a', 'b', 'c', 'd'] as const;
    const seen = new Map<string, number>();
    // i = 3, 2, 1 の各ステップで j を 0..i から選ぶ。乱数はその j の区間の中央 (j + 0.5) / (i + 1)
    for (let j3 = 0; j3 <= 3; j3 += 1) {
      for (let j2 = 0; j2 <= 2; j2 += 1) {
        for (let j1 = 0; j1 <= 1; j1 += 1) {
          const random = sequence([(j3 + 0.5) / 4, (j2 + 0.5) / 3, (j1 + 0.5) / 2]);
          const key = shuffleChoices(items, random).join('');
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
      }
    }
    expect(seen.size).toBe(24);
    for (const count of seen.values()) expect(count).toBe(1);
    for (const key of seen.keys()) expect([...key].sort().join('')).toBe('abcd');
  });

  it('random が常に 0 を返すと [b, c, d, a] になる', () => {
    expect(shuffleChoices(['a', 'b', 'c', 'd'], () => 0)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('入力の配列を変えず、要素の集合が同じ別の配列を返す', () => {
    const items = ['a', 'b', 'c', 'd'];
    const result = shuffleChoices(items, () => 0);
    expect(items).toEqual(['a', 'b', 'c', 'd']);
    expect(result).not.toBe(items);
    expect([...result].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('0 件は空の新しい配列を返す', () => {
    const items: string[] = [];
    const result = shuffleChoices(items, () => 0.5);
    expect(result).toEqual([]);
    expect(result).not.toBe(items);
  });

  it('1 件はそのままの内容の新しい配列を返す', () => {
    const items = ['a'];
    const result = shuffleChoices(items, () => 0.5);
    expect(result).toEqual(['a']);
    expect(result).not.toBe(items);
  });

  it('random が 1 を返しても範囲外を参照せず、並べ替えた配列を返す', () => {
    const items = ['a', 'b', 'c', 'd'];
    const result = shuffleChoices(items, () => 1);
    expect(result).toHaveLength(4);
    expect(result).not.toContain(undefined);
    expect([...result].sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

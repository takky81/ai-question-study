import { describe, expect, it } from 'vitest';

import { createBuildInfo, formatBuildTime } from './buildInfo';

describe('formatBuildTime', () => {
  it('UTC の時刻を日本時間で表す', () => {
    expect(formatBuildTime(new Date('2026-11-22T06:30:00Z'))).toBe('2026.11.22 15:30');
  });

  it('日付をまたぐ時差も反映する', () => {
    expect(formatBuildTime(new Date('2026-12-31T15:05:00Z'))).toBe('2027.01.01 00:05');
  });
});

describe('createBuildInfo', () => {
  it('コミットハッシュを 7 桁に短縮する', () => {
    const info = createBuildInfo({ now: new Date('2026-11-22T06:30:00Z'), commit: 'd51ad3f0123456789' });
    expect(info).toEqual({ label: '2026.11.22 15:30', commit: 'd51ad3f' });
  });

  it('ハッシュが取れないときは unknown にする', () => {
    expect(createBuildInfo({ now: new Date(), commit: '  ' }).commit).toBe('unknown');
    expect(createBuildInfo({ now: new Date() }).commit).toBe('unknown');
  });
});

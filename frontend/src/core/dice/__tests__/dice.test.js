import { describe, expect, it } from 'vitest';
import { bandChance, checkPreset, eventPreset, expandBands, facesFromDefault, findGaps, formatChance, maxPromptChars, parseBands } from '../diceRules.js';
import { dieOrientation, dieShape, faceLabels, projectFaces } from '../polyhedra.js';

const row = (min, max, prompt = '') => ({ min, max, prompt });

describe('区间规则', () => {
  it('排序、开放上限与逐行报错', () => {
    const { bands, errors } = parseBands([row('6', ''), row('1', '5')]);
    expect(bands.map(({ min, max }) => [min, max])).toEqual([[1, 5], [6, null]]);
    expect(errors).toEqual(['', '']);
    expect(parseBands([row('1', ''), row('9', '10')]).errors[1]).toMatch(/重叠/);
    expect(parseBands([row('', '3'), row('5', '2'), row('0', ''), row('1.5', '')]).errors.every(Boolean)).toBe(true);
  });

  it('概率与空档按面数计算', () => {
    const bands = [{ min: 1, max: 5 }, { min: 16, max: null }];
    expect(bandChance(bands[0], 10)).toBe(0.5);
    expect(bandChance(bands[0], 20)).toBe(0.25);
    expect(bandChance(bands[1], 10)).toBe(0);
    expect(formatChance(0)).toBe('掷不到');
    expect(formatChance(1 / 1e9)).toBe('不到 0.1%');
    expect(findGaps(bands, 20)).toEqual([{ min: 6, max: 15 }]);
    expect(findGaps(bands, 10)).toEqual([{ min: 6, max: 10 }]);
    expect(findGaps([], 2)).toEqual([{ min: 1, max: 2 }]);
  });

  it('展开后每个点数保留原区间的提示词，超出面数的档位不丢', () => {
    const rows = expandBands([{ min: 1, max: 2, prompt: '甲' }, { min: 4, max: 8, prompt: '乙' }, { min: 9, max: null, prompt: '丙' }], 5);
    expect(rows.map((r) => r.prompt)).toEqual(['甲', '甲', '', '乙', '乙', '乙', '丙']);
    expect(rows.slice(5).map((r) => [r.min, r.max])).toEqual([['6', '8'], ['9', '']]);
    expect(parseBands(rows).errors.every((error) => !error)).toBe(true);
  });

  it('初始值换算面数', () => {
    expect([facesFromDefault('12.9'), facesFromDefault('"8"'), facesFromDefault('1'), facesFromDefault(null), facesFromDefault('x')])
      .toEqual([12, 8, null, null, null]);
  });

  it('预设本身合法；没有数值状态时退为固定面数', () => {
    for (const preset of [eventPreset(), checkPreset('f'), checkPreset()]) {
      const rows = preset.bands.map((b) => row(String(b.min), b.max === null ? '' : String(b.max), b.prompt));
      expect(parseBands(rows).errors.every((error) => !error)).toBe(true);
    }
    expect(checkPreset().face_source).toBe('fixed');
    expect(maxPromptChars([{ enabled: 0, bands: [{ prompt: 'xxxx' }] }, { enabled: 1, bands: [{ prompt: 'ab' }, { prompt: 'abc' }] }])).toBe(3);
  });
});

describe('骰形', () => {
  it.each([[4, 3], [6, 4], [8, 3], [10, 4], [12, 5], [20, 3]])('%i 面骰有对应数量的 %i 边形面', (faces, corners) => {
    const shape = dieShape(faces);
    expect(shape.generic).toBe(false);
    expect(shape.faces.map((face) => face.corners.length)).toEqual(Array(faces).fill(corners));
  });

  it.each([2, 4, 6, 8, 10, 12, 20, 37])('%i 面骰停稳时点数面正对玩家且正立', (faces) => {
    const front = projectFaces(faces, dieOrientation(faces, [1, 0, 0], 0));
    const [a, , , d] = front[0].text.match(/-?[\d.]+/g).map(Number);
    expect(a).toBeGreaterThan(0.85);
    expect(d).toBeGreaterThan(0.85);
    expect(front.some((face) => face === null)).toBe(true);
  });

  it('面上的点数不重复，掷出的在第 0 面；非常见骰形放不下长数字就留空', () => {
    expect(faceLabels(20, 7)[0]).toBe('7');
    expect(new Set(faceLabels(20, 7)).size).toBe(20);
    expect(faceLabels(1000, 999)[0]).toBe('999');
    expect(faceLabels(10000, 1234)[0]).toBe('');
  });
});

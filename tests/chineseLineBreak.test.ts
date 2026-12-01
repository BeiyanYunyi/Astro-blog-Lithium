import assert from 'node:assert/strict';
import test from 'node:test';
import {
  layoutChineseParagraph,
  type ChineseLayoutToken,
} from '../src/utils/chineseLineBreak.ts';

function layout(text: string, width: number) {
  const tokens = [...text.matchAll(/[A-Za-z-]+|./gu)].map(([token]) => ({
    text: token,
    width: /^[A-Za-z]/.test(token) ? token.length * 8 : token === ' ' ? 5 : 16,
  }));
  const lines = layoutChineseParagraph(tokens, width, 16);
  assert.ok(lines);
  return lines.map(({ start, end, beforeAdjustments, adjustments }) => {
    const line = tokens.slice(start, end);
    const used = line.reduce(
      (total, token, index) =>
        total + token.width + beforeAdjustments[index]! + adjustments[index]!,
      0,
    );
    assert.ok(used <= width + 1e-6);
    return { line, text: line.map(({ text }) => text).join(''), adjustments };
  });
}

test('wraps an overwide code span without changing its internal spacing', () => {
  const literal = { kind: 'code' } as const;
  const text = '甲， 乙/丙';
  const tokens = Array.from(text, (text) => ({ text, width: 16, literal }));
  const lines = layoutChineseParagraph(tokens, 50, 16);
  assert.ok(lines && lines.length > 1);
  assert.equal(
    lines
      .map(({ start, end }) =>
        tokens
          .slice(start, end)
          .map(({ text }) => text)
          .join(''),
      )
      .join(''),
    text,
  );
  for (const line of lines) {
    assert.ok(line.adjustments.every((gap) => gap === 0));
    assert.ok(line.beforeAdjustments.every((gap) => gap === 0));
  }
});

test('justifies URL fragments without inserting a hyphen', () => {
  const literal = { kind: 'url' } as const;
  const tokens = Array.from('https://example.com/abcdefgh', (text) => ({
    text,
    width: 8,
    literal,
  }));
  const lines = layoutChineseParagraph(tokens, 34, 16);
  assert.ok(lines && lines.length > 1);
  assert.ok(lines.some((line) => line.adjustments.some((gap) => gap > 0)));
  assert.ok(lines.every((line) => !line.hyphenated));
});

test('breaks code that fits the column when surrounding prose aligns better', () => {
  const literal = { kind: 'code' } as const;
  const tokens = [
    ...Array.from('甲乙丙', (text) => ({ text, width: 16 })),
    ...Array.from('abcde', (text) => ({ text, width: 8, literal })),
    ...Array.from('丁戊己庚辛', (text) => ({ text, width: 16 })),
  ];
  const lines = layoutChineseParagraph(tokens, 64, 16);
  assert.ok(lines);
  assert.equal(lines[0]?.end, 4);
  assert.ok(lines[0]!.adjustments[0]! > 0);
  assert.deepEqual(lines[1]!.adjustments.slice(0, 3), [0, 0, 0]);
  assert.ok(lines[1]!.adjustments[3]! > 0);
});

test('keeps opening quotes off automatic line boundaries in tight columns', () => {
  for (const width of [48, 64, 72, 80, 96]) {
    const lines = layout('甲乙丙“冠状病毒已在武汉传播”？下一段', width);
    assert.ok(lines.length > 1);
    for (const { text } of lines) {
      assert.doesNotMatch(text, /^[“”？]|“$/u);
    }
  }
});

function quoteFixture(text: string, quoteWidth: number) {
  const ink: Record<string, NonNullable<ChineseLayoutToken['ink']>> = {
    '“': { left: 1, right: 7 },
    '”': { left: 2, right: 8 },
    '，': { left: 1, right: 7 },
    '。': { left: 2, right: 8 },
  };
  const tokens = Array.from(text, (char): ChineseLayoutToken => ({
    text: char,
    width: /[“”]/u.test(char) ? quoteWidth : 16,
    ...(ink[char] ? { ink: ink[char] } : {}),
  }));
  return positionTokens(tokens);
}

function positionTokens(tokens: ChineseLayoutToken[]) {
  const lines = layoutChineseParagraph(tokens, 240, 16);
  assert.equal(lines?.length, 1);
  const line = lines![0]!;
  let next = 0;
  return tokens.map(({ width, ink }, index) => {
    const start = next;
    const origin = start + line.beforeAdjustments[index]!;
    next = origin + width + line.adjustments[index]!;
    return {
      start,
      end: next,
      inkStart: origin + (ink?.left ?? 0),
      inkEnd: origin + (ink?.right ?? width),
    };
  });
}

test('isolated quotes reserve a Han cell and align to the quoted text', () => {
  for (const width of [9, 16]) {
    const [, opening, , closing] = quoteFixture('甲“乙”丙', width);
    assert.equal(opening!.end - opening!.start, 16);
    assert.equal(opening!.inkEnd, opening!.end);
    assert.equal(closing!.end - closing!.start, 16);
    assert.equal(closing!.inkStart, closing!.start);
  }
});

test('adjacent punctuation squeezes the whitespace without overlapping ink', () => {
  const layout = quoteFixture('甲，“乙”。甲', 9);
  const [, comma, opening, , closing, period, last] = layout;
  assert.equal(opening!.end - comma!.start, 24);
  assert.equal(period!.end - closing!.start, 24);
  assert.ok(comma!.inkEnd < opening!.inkStart);
  assert.ok(closing!.inkEnd < period!.inkStart);
  assert.equal(last!.start, 80);
});

test('footnotes squeeze on both sides next to punctuation and stay attached', () => {
  const tokens: ChineseLayoutToken[] = [
    { text: '甲', width: 16 },
    { text: '”', width: 9, ink: { left: 2, right: 8 } },
    {
      text: '\ufffc',
      width: 8,
      ink: { left: 1, right: 7 },
      annotation: 'footnote',
    },
    { text: '。', width: 16, ink: { left: 2, right: 8 } },
    ...Array.from('乙丙丁', (text) => ({ text, width: 16 })),
  ];
  const [, quote, note, period] = positionTokens(tokens);
  assert.equal(note!.inkStart - quote!.inkEnd, 1);
  assert.equal(period!.inkStart - note!.inkEnd, 1);

  const lines = layoutChineseParagraph(tokens, 48, 16);
  assert.ok(lines && lines.length > 1);
  const first = lines[0]!;
  assert.equal(first.start, 0);
  assert.ok(first.end > 3);

  tokens[2]!.annotation = 'script';
  const [, scriptQuote, script] = positionTokens(tokens);
  assert.equal(script!.inkStart - scriptQuote!.inkEnd, 11);
});

test('moves a hyphenated English term onto a line where it fits', () => {
  const lines = layout('甲乙丙 Decoder-only 丁戊己庚辛壬', 110);
  assert.deepEqual(
    lines.map(({ text }) => text),
    ['甲乙丙', 'Decoder-only', '丁戊己庚辛壬'],
  );
});

test('spaces percent and plus next to Han without opening gaps within Western text', () => {
  assert.deepEqual(
    layout('约80%的比例', 240)[0]?.adjustments,
    [4, 0, 0, 4, 0, 0, 0],
  );
  assert.deepEqual(
    layout('敏感词+人工审查', 240)[0]?.adjustments,
    [0, 0, 4, 4, 0, 0, 0, 0],
  );
  assert.deepEqual(layout('增长+5%', 240)[0]?.adjustments, [0, 4, 0, 0, 0]);
});

test('spaces a backslash escape after Han and keeps the escape together', () => {
  assert.deepEqual(
    layout('将\\u0020', 240)[0]?.adjustments,
    [4, 0, 0, 0, 0, 0, 0],
  );
});

test('bounds explicit and implicit mixed-script spacing and varies it per line', () => {
  const sample = '甲 A乙 BC丙 D丁 Foo戊 Bar己 Q庚辛壬癸';
  const latin = /^[A-Za-z]/;
  const han = /^\p{Script=Han}/u;
  for (const width of [37, 51, 64, 90, 96]) {
    const lines = layout(sample, width);
    const gapsByLine = lines.map(({ line, adjustments }) =>
      line.flatMap(({ text, width }, index) => {
        const next = line[index + 1]?.text;
        const previous = text === ' ' ? line[index - 1]?.text : text;
        if (!previous || !next) return [];
        const mixed =
          (latin.test(previous) && han.test(next)) ||
          (han.test(previous) && latin.test(next));
        if (!mixed) return [];
        return [(text === ' ' ? width : 0) + adjustments[index]!];
      }),
    );
    const firstGaps = gapsByLine.flatMap((gaps) => gaps.slice(0, 1));
    assert.ok(firstGaps.some((gap) => Math.abs(gap - firstGaps[0]!) > 0.1));
    for (const gap of gapsByLine.flat()) {
      assert.ok(
        gap >= 2 - 1e-6 && gap <= 8 + 1e-6,
        `width ${width}, gap ${gap}`,
      );
    }
  }
});

function hanTokens(text: string): ChineseLayoutToken[] {
  return Array.from(text, (text) => ({ text, width: 16 }));
}

function lineTexts(tokens: ChineseLayoutToken[], width: number) {
  const lines = layoutChineseParagraph(tokens, width, 16);
  assert.ok(lines);
  return lines.map(
    ({ start, end, hyphenated }) =>
      tokens
        .slice(start, end)
        .map(({ text }) => text)
        .join('') + (hyphenated ? '-' : ''),
  );
}

test('hyphenates a word only when the first pass fails', () => {
  const automatic = { width: 6, automatic: true };
  const tokens: ChineseLayoutToken[] = [
    ...hanTokens('甲乙丙丁戊己'),
    { text: 'hyph', width: 32, hyphen: automatic },
    { text: 'en', width: 16, hyphen: automatic },
    { text: 'ation', width: 40 },
    ...hanTokens('庚辛壬癸子丑'),
  ];
  assert.deepEqual(lineTexts(tokens, 400), [
    '甲乙丙丁戊己hyphenation庚辛壬癸子丑',
  ]);
  assert.deepEqual(lineTexts(tokens, 160), [
    '甲乙丙丁戊己hyphen-',
    'ation庚辛壬癸子丑',
  ]);
});

test('breaks after an explicit hyphen without adding another', () => {
  const tokens: ChineseLayoutToken[] = [
    ...hanTokens('甲乙丙丁戊己'),
    { text: 'Decoder-', width: 64, hyphen: { width: 0, automatic: false } },
    { text: 'only', width: 32 },
    ...hanTokens('庚辛壬癸子丑'),
  ];
  assert.deepEqual(lineTexts(tokens, 168), [
    '甲乙丙丁戊己Decoder-',
    'only庚辛壬癸子丑',
  ]);
});

test('a runt penalty keeps a lone character off the last line', () => {
  // Shrinking the punctuation would otherwise leave 天 alone.
  const tokens = hanTokens(
    '甲乙，丙丁戊，己庚辛，壬癸子丑，寅卯辰。巳午未，申酉戌亥天',
  );
  assert.deepEqual(lineTexts(tokens, 216), [
    '甲乙，丙丁戊，己庚辛，壬癸',
    '子丑，寅卯辰。巳午未，申酉',
    '戌亥天',
  ]);
});

test('curly quotes narrow to 3/4 of a Han cell when a line must shrink', () => {
  const tokens: ChineseLayoutToken[] = Array.from('甲乙“丙丁”戊己', (text) => ({
    text,
    width: /[“”]/u.test(text) ? 9 : 16,
  }));
  const cells = (width: number) => {
    const lines = layoutChineseParagraph(tokens, width, 16);
    assert.equal(lines?.length, 1);
    const { beforeAdjustments, adjustments } = lines![0]!;
    // The cell of a quote runs from the end of the Han character before it
    // to the start of the one after it.
    let next = 0;
    const origins = tokens.map(({ width }, index) => {
      const origin = next + beforeAdjustments[index]!;
      next = origin + width + adjustments[index]!;
      return origin;
    });
    return [origins[3]! - origins[1]! - 16, origins[6]! - origins[4]! - 16];
  };
  assert.deepEqual(cells(128), [16, 16]);
  for (const cell of cells(124)) assert.ok(Math.abs(cell - 14) < 1e-6);
  for (const cell of cells(120)) assert.ok(Math.abs(cell - 12) < 1e-6);
  assert.ok(layoutChineseParagraph(tokens, 118, 16)!.length > 1);
});

/** The advance of each line, from its first origin to the end of its last token. */
function lineExtents(tokens: ChineseLayoutToken[], width: number) {
  const lines = layoutChineseParagraph(tokens, width, 16);
  assert.ok(lines);
  return lines.map(({ start, end, beforeAdjustments, adjustments }) => {
    let extent = 0;
    for (let index = start; index < end; index++) {
      extent +=
        beforeAdjustments[index - start]! +
        tokens[index]!.width +
        adjustments[index - start]!;
    }
    return {
      text: tokens
        .slice(start, end)
        .map(({ text }) => text)
        .join(''),
      extent,
    };
  });
}

test('full-cell punctuation at a line edge narrows to its glyph', () => {
  // The closing quote's glyph covers half a cell; its ink meets the edge.
  const quoted = Array.from('甲乙丙丁戊”己庚辛壬癸子', (text) => ({
    text,
    width: text === '”' ? 9 : 16,
  }));
  const [first] = lineExtents(quoted, 88);
  assert.equal(first!.text, '甲乙丙丁戊”');
  assert.ok(Math.abs(first!.extent - 88) < 1e-6);

  // A full stop whose ink ends 10px before its advance.
  const stopped: ChineseLayoutToken[] = Array.from(
    '甲乙丙丁戊。己庚辛壬癸子',
    (text) =>
      text === '。'
        ? { text, width: 16, ink: { left: 2, right: 6 } }
        : { text, width: 16 },
  );
  const [line] = lineExtents(stopped, 86);
  assert.equal(line!.text, '甲乙丙丁戊。');
  assert.ok(Math.abs(line!.extent - 86) < 1e-6);
});

test('an opening quote at a paragraph start narrows to its glyph', () => {
  // Opening quotes cannot start a later line, only the paragraph.
  const tokens = Array.from('“甲乙丙”丁戊', (text) => ({
    text,
    width: /[“”]/u.test(text) ? 9 : 16,
  }));
  const lines = layoutChineseParagraph(tokens, 200, 16);
  assert.ok(lines);
  // The quote's face is the last 8px of its 9px advance: shifting the glyph
  // back by 1px puts that face at the line start.
  assert.ok(Math.abs(lines[0]!.beforeAdjustments[0]! + 1) < 1e-6);
});

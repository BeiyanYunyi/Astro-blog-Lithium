import {
  clearCache,
  measureNaturalWidth,
  prepareWithSegments,
} from '@chenglou/pretext';
import {
  fullWidthPunctuationTrim,
  layoutChineseParagraph,
  type ChineseLayoutToken,
} from './chineseLineBreak';

type Position = { node: Text; offset: number } | { node: Element };
type Token = ChineseLayoutToken & {
  start: Position;
  end: Position;
  codeDecoration?: number;
  textDecoration?: string;
};
type Edit = {
  node: HTMLElement;
  position: Position;
  side: 'before' | 'after';
  endOffset?: number;
};
type Run = { tokens: Token[]; hardBreak: Position | undefined };
type MeasurementStyle = {
  font: string;
  letterSpacing: number;
  wordSpacing: number;
  widths: Map<string, number>;
};
type Word = { token: Token; style: MeasurementStyle; lang: string };
type Paragraph = {
  width: number;
  runs?: Run[] | null;
  restore?: () => void;
};

const han = /\p{Script=Han}/u;
const eastAsian =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const punctuation = /^[\p{Punctuation}－～]\p{Variation_Selector}*$/u;
const wordPunctuation = /^[.'’_:/@%+-]$/u;
const rightToLeft = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Bidi_Control}]/u;
const explicitBreak = /^[\r\n]+$/;
const collapsible = /^[\t\f\r ]+$/;
const latinWord = /^(?=.*\p{Script=Latin})[\p{L}\p{M}\p{N}.'’_:/@%+-]+$/u;
const explicitHyphen = /[-‐]$/u;
const segmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
    : undefined;

const inlineTags =
  'a, abbr, b, del, em, i, ins, mark, s, small, span, strong, u';
const footnoteLink = 'a[data-footnote-ref], a[data-footnote-backref]';
// Keep ruby bases and their annotations together in the browser layout.
const atomicTags = `code, kbd, samp, sub, sup, ruby, .katex, ${footnoteLink}`;
const excluded =
  'header, .not-prose, astro-island, [popover], [contenteditable], [hidden]';

const measuredWidths = new Map<string, Map<string, number>>();
const measuredInk = new Map<string, NonNullable<ChineseLayoutToken['ink']>>();
let measurementContext: CanvasRenderingContext2D | null | undefined;

function measurementFont(style: CSSStyleDeclaration) {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function measurementStyle(style: CSSStyleDeclaration): MeasurementStyle {
  const font = measurementFont(style);
  const letterSpacing = Number.parseFloat(style.letterSpacing) || 0;
  const wordSpacing = Number.parseFloat(style.wordSpacing) || 0;
  const key = `${font}/${letterSpacing}/${wordSpacing}`;
  let widths = measuredWidths.get(key);
  if (!widths) {
    widths = new Map();
    measuredWidths.set(key, widths);
  }
  return { font, letterSpacing, wordSpacing, widths };
}

function textWidth(
  text: string,
  { font, letterSpacing, wordSpacing, widths }: MeasurementStyle,
) {
  const cached = widths.get(text);
  if (cached !== undefined) return cached;

  const prepared = prepareWithSegments(text, font, {
    whiteSpace: 'pre-wrap',
    letterSpacing,
  });
  const width =
    text === ' '
      ? (prepared.widths[0] ?? 0) + wordSpacing
      : measureNaturalWidth(prepared);
  widths.set(text, width);
  return width;
}

function glyphInk(text: string, font: string) {
  if (measurementContext === undefined)
    measurementContext = document.createElement('canvas').getContext('2d');
  if (!measurementContext) return {};
  const key = `${font}/${text}`;
  let ink = measuredInk.get(key);
  if (!ink) {
    measurementContext.font = font;
    const metrics = measurementContext.measureText(text);
    const left = -metrics.actualBoundingBoxLeft;
    const right = metrics.actualBoundingBoxRight;
    if (!Number.isFinite(left) || !Number.isFinite(right) || right <= left)
      return {};
    ink = { left, right };
    measuredInk.set(key, ink);
  }
  return { ink };
}

const hyphenationBreaks = new Map<string, number[]>();

function hyphenationLanguage(node: Node) {
  const lang =
    node.parentElement?.closest('[lang]')?.getAttribute('lang') ?? '';
  // Latin words in Chinese prose are mostly English.
  return !lang || /^(?:zh|ja|ko)\b/i.test(lang) ? 'en' : lang;
}

/**
 * Ask the browser where it may break each word instead of computing
 * hyphenation points: lay the words out with `hyphens: auto` in a column
 * narrower than any fragment, so every opportunity becomes a line break,
 * and read the offsets back from the line each grapheme lands on.
 */
function probeHyphenation(words: Word[], graphemes: Intl.Segmenter) {
  const missing = new Map<string, { text: string; lang: string }>();
  for (const { token, lang } of words) {
    const key = `${lang}\0${token.text}`;
    if (!hyphenationBreaks.has(key))
      missing.set(key, { text: token.text, lang });
  }
  if (!missing.size) return;

  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText =
    'position:absolute;top:0;left:0;width:0;visibility:hidden;' +
    'hyphens:auto;-webkit-hyphens:auto;white-space:normal;' +
    'word-break:normal;overflow-wrap:normal';
  const probes = [...missing].map(([key, { text, lang }]) => {
    const probe = document.createElement('div');
    probe.lang = lang;
    probe.textContent = text;
    host.append(probe);
    return { key, node: probe.firstChild as Text };
  });
  document.body.append(host);
  const range = document.createRange();
  for (const { key, node } of probes) {
    const breaks: number[] = [];
    let top: number | undefined;
    for (const { segment, index } of graphemes.segment(node.data)) {
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const rect = range.getBoundingClientRect();
      if (top !== undefined && rect.top > top + 1) breaks.push(index);
      top = rect.top;
    }
    hyphenationBreaks.set(key, breaks);
  }
  host.remove();
}

/** Split words at the breaks the browser allows into discretionary fragments. */
function splitWords(runs: Run[], words: Word[], graphemes: Intl.Segmenter) {
  if (!words.length) return runs;
  probeHyphenation(words, graphemes);
  const fragments = new Map<Token, Token[]>();
  for (const { token, style, lang } of words) {
    const breaks = hyphenationBreaks.get(`${lang}\0${token.text}`);
    const { text, start } = token;
    if (!breaks?.length || !('offset' in start)) continue;

    const parts: Token[] = [];
    let from = 0;
    let left = 0;
    const cut = (offset: number, hyphen?: Token['hyphen']) => {
      // Measure prefixes so the fragments keep the kerning of the word.
      const right =
        offset === text.length
          ? token.width
          : textWidth(text.slice(0, offset), style);
      parts.push({
        text: text.slice(from, offset),
        width: Math.max(0, right - left),
        start: { node: start.node, offset: start.offset + from },
        end: { node: start.node, offset: start.offset + offset },
        ...(hyphen ? { hyphen } : {}),
      });
      from = offset;
      left = right;
    };
    for (const offset of breaks) {
      const before = text.slice(0, offset);
      const explicit = explicitHyphen.test(before);
      // Keep hyphenation inside letters and breaks after a typed hyphen;
      // ignore other opportunities such as after a slash.
      if (
        !explicit &&
        !(/\p{L}\p{M}*$/u.test(before) && /^\p{L}/u.test(text.slice(offset)))
      )
        continue;
      cut(offset, {
        width: explicit ? 0 : textWidth('-', style),
        automatic: !explicit,
      });
    }
    if (!parts.length) continue;
    cut(text.length);
    fragments.set(token, parts);
  }
  if (!fragments.size) return runs;
  return runs.map(({ tokens, hardBreak }) => ({
    hardBreak,
    tokens: tokens.flatMap((token) => fragments.get(token) ?? [token]),
  }));
}

function tokenize(text: string, segmenter: Intl.Segmenter) {
  const parts = [...segmenter.segment(text)];
  const tokens: { text: string; index: number }[] = [];
  let word: { text: string; index: number } | undefined;
  const isWordCharacter = (value: string) =>
    !eastAsian.test(value) && /[\p{L}\p{N}\p{M}]/u.test(value);

  for (const [index, { segment, index: offset }] of parts.entries()) {
    const next = parts[index + 1]?.segment ?? '';
    if (
      !collapsible.test(segment) &&
      !explicitBreak.test(segment) &&
      !eastAsian.test(segment) &&
      (!punctuation.test(segment) ||
        (word && wordPunctuation.test(segment) && isWordCharacter(next)))
    ) {
      if (word) word.text += segment;
      else {
        word = { text: segment, index: offset };
        tokens.push(word);
      }
    } else {
      word = undefined;
      tokens.push({ text: segment, index: offset });
    }
  }
  return tokens;
}

function literalTokens(
  node: Text,
  graphemes: Intl.Segmenter,
  measurement: MeasurementStyle,
  kind: NonNullable<Token['literal']>['kind'],
): Token[] {
  const literal = { kind };
  return Array.from(graphemes.segment(node.data), ({ segment, index }) => ({
    text: segment,
    width: textWidth(segment, measurement),
    start: { node, offset: index },
    end: { node, offset: index + segment.length },
    literal,
  }));
}

function readRuns(
  paragraph: HTMLElement,
  paragraphStyle: CSSStyleDeclaration,
  paragraphMeasurement: MeasurementStyle,
): Run[] | null {
  if (!segmenter || rightToLeft.test(paragraph.textContent)) return null;
  const graphemes = segmenter;
  if (
    paragraphStyle.display !== 'block' ||
    !['start', 'left'].includes(paragraphStyle.textAlign) ||
    !['normal', 'pre-line'].includes(paragraphStyle.whiteSpace)
  ) {
    return null;
  }

  const runs: Run[] = [];
  const words: Word[] = [];
  let tokens: Token[] = [];
  let pendingSpace: Token | undefined;
  const push = (token: Token) => {
    if (pendingSpace && tokens.length) tokens.push(pendingSpace);
    pendingSpace = undefined;
    tokens.push(token);
  };
  const endRun = (hardBreak?: Position) => {
    runs.push({ tokens, hardBreak });
    tokens = [];
    pendingSpace = undefined;
  };

  function visit(parent: Element, inheritedDecoration?: string): boolean {
    const style =
      parent === paragraph ? paragraphStyle : getComputedStyle(parent);
    if (
      style.direction !== 'ltr' ||
      style.writingMode !== 'horizontal-tb' ||
      style.textTransform !== 'none' ||
      style.textIndent !== '0px' ||
      style.whiteSpace !== paragraphStyle.whiteSpace
    )
      return false;

    const measurement =
      parent === paragraph ? paragraphMeasurement : measurementStyle(style);
    const textDecoration =
      style.textDecorationLine === 'none'
        ? inheritedDecoration
        : style.textDecoration;
    for (const node of parent.childNodes) {
      if (node instanceof Text) {
        if (parent.matches('a[href]') && /^https?:\/\/\S+$/iu.test(node.data)) {
          for (const token of literalTokens(
            node,
            graphemes,
            measurement,
            'url',
          ))
            push(token);
          continue;
        }
        for (const { text, index } of tokenize(node.data, graphemes)) {
          const start = { node, offset: index };
          const end = { node, offset: index + text.length };
          if (explicitBreak.test(text) && style.whiteSpace === 'pre-line') {
            endRun(end);
          } else if (explicitBreak.test(text) || collapsible.test(text)) {
            pendingSpace ??= {
              text: ' ',
              width: textWidth(' ', measurement),
              start,
              end,
            };
          } else {
            const token: Token = {
              text,
              width: textWidth(text, measurement),
              ...(punctuation.test(text)
                ? {
                    ...glyphInk(text, measurement.font),
                    textDecoration,
                  }
                : {}),
              start,
              end,
            };
            push(token);
            if (latinWord.test(text))
              words.push({
                token,
                style: measurement,
                lang: hyphenationLanguage(node),
              });
          }
        }
        continue;
      }
      if (!(node instanceof Element)) continue;
      if (node.matches(excluded)) return false;
      // A block image already starts and ends a line, even inside a paragraph.
      if (
        node.matches('br') ||
        (node.matches('img') && getComputedStyle(node).display === 'block')
      )
        endRun();
      else if (
        node.matches(atomicTags) ||
        (node.matches(inlineTags) &&
          getComputedStyle(node).display === 'inline-block')
      ) {
        // Measure the box on one line. Formulas such as KaTeX leave break
        // opportunities between their parts and report several fragments,
        // even on a single line, so take the union of fragments that share
        // the line.
        const element = node as HTMLElement;
        const { whiteSpace } = element.style;
        element.style.whiteSpace = node.matches('code') ? 'pre' : 'nowrap';
        const boxes = [...node.getClientRects()];
        const codeText =
          node.matches('code') &&
          node.childNodes.length === 1 &&
          node.firstChild instanceof Text &&
          node.firstChild.length
            ? node.firstChild
            : undefined;
        let codeBounds: DOMRect | undefined;
        if (codeText) {
          const range = document.createRange();
          range.selectNodeContents(node);
          codeBounds = range.getBoundingClientRect();
        }
        element.style.whiteSpace = whiteSpace;
        const first = boxes[0];
        if (
          !first ||
          boxes.some(
            ({ top, bottom }) =>
              Math.abs(top - first.top) > 1 ||
              Math.abs(bottom - first.bottom) > 1,
          )
        )
          return false;
        const left = Math.min(...boxes.map(({ left }) => left));
        const box = {
          left,
          width: Math.max(...boxes.map(({ right }) => right)) - left,
        };
        if (box.width === 0) return false;
        const footnote = node.matches(footnoteLink)
          ? node
          : node.querySelector(footnoteLink);
        const annotation = footnote
          ? 'footnote'
          : node.matches('sub, sup')
            ? 'script'
            : undefined;
        const ink =
          footnote &&
          glyphInk(
            footnote.textContent.trim(),
            measurementFont(getComputedStyle(footnote)),
          ).ink;
        const inset = footnote
          ? footnote.getBoundingClientRect().left - box.left
          : 0;
        const position = { node };
        if (codeText && codeBounds) {
          const fragments = literalTokens(
            codeText,
            graphemes,
            measurementStyle(getComputedStyle(node)),
            'code',
          );
          const first = fragments[0]!;
          const last = fragments[fragments.length - 1]!;
          // Keep the code's padding at its outer edges.
          first.start = position;
          first.codeDecoration = codeBounds.left - box.left;
          last.end = position;
          last.codeDecoration =
            (last.codeDecoration ?? 0) +
            box.left +
            box.width -
            codeBounds.right;
          for (const fragment of fragments) {
            fragment.width += fragment.codeDecoration ?? 0;
            push(fragment);
          }
          continue;
        }
        push({
          text: '\uFFFC',
          width: box.width,
          start: position,
          end: position,
          ...(annotation ? { annotation } : {}),
          ...(ink
            ? { ink: { left: ink.left + inset, right: ink.right + inset } }
            : {}),
        });
      } else if (!node.matches(inlineTags) || !visit(node, textDecoration))
        return false;
    }
    return true;
  }

  if (!visit(paragraph)) return null;
  endRun();
  return splitWords(runs, words, graphemes);
}

function afterLink(position: Position): Position {
  const { node } = position;
  if ('offset' in position && position.offset !== position.node.length)
    return position;

  const link = node.parentElement?.closest('a');
  if (!link) return position;
  // The same boundary can be inside nested formatting at the end of the link.
  for (let child: Node = node; child !== link; child = child.parentNode!) {
    if (child.nextSibling) return position;
  }
  return { node: link };
}

function spacing(position: Position, side: Edit['side'], amount: number): Edit {
  const node = document.createElement('span');
  node.className = 'print:hidden';
  node.setAttribute('aria-hidden', 'true');
  // Edits of whole elements are siblings, so check their parent as well.
  if (amount > 0 && position.node.parentElement?.closest('a')) {
    // WebKit skips margins when drawing the link's underline. Generated
    // whitespace carries the underline without adding copyable spaces.
    node.classList.add('after:blog-link-spacing');
    node.style.setProperty('--blog-link-spacing', `${amount}px`);
  } else {
    node.style.marginInlineEnd = `${amount}px`;
  }
  return { node, position, side };
}

function compressedPunctuation(
  token: Token,
  leading: number,
  trailing: number,
): Edit | undefined {
  if (!('offset' in token.start) || !('offset' in token.end)) return;
  const node = document.createElement('span');
  const trim = leading + trailing;
  const scale = 1 - trim / token.width;
  node.className = 'blog-compressed-punctuation';
  node.dataset.blogGlyph = token.text;
  node.style.setProperty('--blog-punctuation-trim', `${-trim}px`);
  node.style.setProperty('--blog-punctuation-scale', `${scale}`);
  node.style.setProperty('--blog-glyph-offset', `${-leading / scale}px`);
  node.style.setProperty('--blog-glyph-scale', `${1 / scale}`);
  if (token.textDecoration)
    node.style.setProperty(
      '--blog-punctuation-decoration',
      token.textDecoration,
    );
  return {
    node,
    position: token.start,
    side: 'before',
    endOffset: token.end.offset,
  };
}

function hyphen(position: Position): Edit {
  const node = document.createElement('span');
  // Generated content is neither copied nor part of the text.
  node.className = "print:hidden after:content-['-']";
  node.setAttribute('aria-hidden', 'true');
  return { node, position, side: 'after' };
}

function lineBreak(position: Position): Edit {
  const node = document.createElement('span');
  // A generated newline breaks the line without adding copyable text.
  node.className = 'print:hidden after:generated-newline';
  node.setAttribute('aria-hidden', 'true');
  return { node, position, side: 'after' };
}

function applyEdits(edits: Edit[]) {
  const textEdits = new Map<Text, (Edit & { offset: number })[]>();
  const afterElement = new Map<Element, Node>();
  const added: Node[] = [];
  for (const edit of edits) {
    const { node, position, side } = edit;
    node.setAttribute('data-blog-typeset-edit', '');
    added.push(node);
    if ('offset' in position) {
      const edits = textEdits.get(position.node) ?? [];
      edits.push({
        ...edit,
        offset: position.offset,
      });
      textEdits.set(position.node, edits);
    } else if (side === 'before') {
      position.node.before(node);
    } else {
      const previous = afterElement.get(position.node) ?? position.node;
      previous.parentNode?.insertBefore(node, previous.nextSibling);
      afterElement.set(position.node, node);
    }
  }

  const originals = new Map<Text, string>();
  for (const [text, edits] of textEdits) {
    originals.set(text, text.data);
    const fragment = document.createDocumentFragment();
    let start = 0;
    // Place gaps and line ends before the wrapped text at a shared offset.
    edits.sort(
      (a, b) =>
        a.offset - b.offset ||
        Number(a.endOffset !== undefined) - Number(b.endOffset !== undefined),
    );
    for (const { offset, node, endOffset = offset } of edits) {
      if (offset > start) {
        const chunk = document.createTextNode(text.data.slice(start, offset));
        fragment.append(chunk);
        added.push(chunk);
      }
      if (endOffset > offset)
        node.textContent = text.data.slice(offset, endOffset);
      fragment.append(node);
      start = endOffset;
    }
    if (start < text.length) {
      const rest = document.createTextNode(text.data.slice(start));
      fragment.append(rest);
      added.push(rest);
    }
    text.data = '';
    text.after(fragment);
  }

  return () => {
    for (const node of added) node.parentNode?.removeChild(node);
    for (const [text, value] of originals) text.data = value;
  };
}

function punctuationBearing(
  token: Token | undefined,
  em: number,
  side: 'before' | 'after',
) {
  if (!token || !('offset' in token.start)) return 0;
  // WebKit can report the full advance as the ink bounds. Use the same
  // conventional trim as the line breaker when no bearings are available.
  if (
    !token.ink ||
    (token.ink.left === 0 && Math.abs(token.ink.right - token.width) < 0.5)
  )
    return fullWidthPunctuationTrim(token, em, side);
  const { left, right } = token.ink;
  return Math.max(
    0,
    Math.min(
      token.width - (right - left),
      side === 'before' ? left : token.width - right,
    ),
  );
}

function measureInBrowser(runs: Run[], punctuationOnly = false): Run[] {
  const sources = new Map<Token, Element>();
  const probes = new Map<Element, Map<string, HTMLElement>>();
  for (const { tokens } of runs) {
    for (const token of tokens) {
      if (
        punctuationOnly &&
        token.annotation !== 'footnote' &&
        (token.literal?.kind === 'code' || !punctuation.test(token.text))
      )
        continue;
      if (!('offset' in token.start) && token.literal?.kind !== 'code') {
        sources.set(token, token.start.node);
        continue;
      }
      const parent =
        'offset' in token.start
          ? token.start.node.parentElement!
          : token.start.node;
      let byText = probes.get(parent);
      if (!byText) {
        byText = new Map();
        probes.set(parent, byText);
      }
      let probe = byText.get(token.text);
      if (!probe) {
        // WebKit may round the edges of text ranges. Measure a box whose
        // width is the text advance, with the typography of the source text.
        probe = document.createElement('span');
        probe.style.cssText =
          'position:absolute;left:0;top:0;width:max-content;' +
          'visibility:hidden;white-space:pre';
        probe.textContent = token.text;
        parent.append(probe);
        byText.set(token.text, probe);
      }
      sources.set(token, probe);
    }
  }

  const widths = new Map<Element, number>();
  for (const source of sources.values()) {
    if (!widths.has(source))
      widths.set(source, source.getBoundingClientRect().width);
  }
  for (const byText of probes.values()) {
    for (const probe of byText.values()) probe.remove();
  }
  return runs.map(({ tokens, hardBreak }) => ({
    hardBreak,
    tokens: tokens.map((token) => {
      const source = sources.get(token);
      return source
        ? { ...token, width: widths.get(source)! + (token.codeDecoration ?? 0) }
        : token;
    }),
  }));
}

function planRuns(runs: Run[], width: number, em: number, hanWidth: number) {
  const edits: Edit[] = [];
  const lineEnds: { node: HTMLElement; justified: boolean }[] = [];
  for (const { tokens, hardBreak } of runs) {
    if (tokens.length) {
      const lines = layoutChineseParagraph(tokens, width, em, hanWidth);
      if (!lines) return;
      for (const [index, line] of lines.entries()) {
        const beforeTrim = line.adjustments.map(() => 0);
        const afterTrim = line.adjustments.map(() => 0);
        for (let i = 0; i <= line.adjustments.length; i++) {
          const before = line.beforeAdjustments[i] ?? 0;
          const after = line.adjustments[i - 1] ?? 0;
          const previous = i > 0 ? tokens[line.start + i - 1] : undefined;
          const current =
            i < line.adjustments.length ? tokens[line.start + i] : undefined;
          const gap = before + after;
          if (gap < -1 / 64) {
            // Trim the facing blank sides so the selectable advances touch.
            const trailing = Math.min(
              -gap,
              punctuationBearing(previous, em, 'after'),
            );
            const leading = Math.min(
              -gap - trailing,
              punctuationBearing(current, em, 'before'),
            );
            if (trailing || leading) {
              if (previous) {
                afterTrim[i - 1] = trailing;
                line.adjustments[i - 1] = gap + trailing + leading;
              }
              if (current) {
                beforeTrim[i] = leading;
                line.beforeAdjustments[i] = previous ? 0 : gap + leading;
              }
              continue;
            }
          }
          const previousEnd = previous?.end;
          const currentStart = current?.start;
          if (
            before &&
            previousEnd &&
            currentStart &&
            'offset' in previousEnd &&
            'offset' in currentStart &&
            previousEnd.node === currentStart.node &&
            previousEnd.offset === currentStart.offset
          ) {
            line.adjustments[i - 1] = gap;
            line.beforeAdjustments[i] = 0;
          }
        }
        for (let index = 0; index < line.adjustments.length; index++) {
          const token = tokens[line.start + index]!;
          const before = line.beforeAdjustments[index]!;
          if (before) edits.push(spacing(token.start, 'before', before));
          const leading = beforeTrim[index]!;
          const trailing = afterTrim[index]!;
          if (leading || trailing) {
            const compressed = compressedPunctuation(token, leading, trailing);
            if (compressed) edits.push(compressed);
          }
          const amount = line.adjustments[index]!;
          if (amount)
            edits.push(spacing(afterLink(token.end), 'after', amount));
        }
        const end = tokens[line.end - 1]!.end;
        if (line.hyphenated) edits.push(hyphen(end));
        const justified = index < lines.length - 1;
        // Keep the marker after the spacing edit when both share a link boundary.
        const markerPosition = afterLink(end);
        const marker = justified
          ? lineBreak(markerPosition)
          : spacing(markerPosition, 'after', 0);
        marker.node.classList.add('blog-typeset-line-end');
        edits.push(marker);
        lineEnds.push({ node: marker.node, justified });
      }
    }
    if (hardBreak) edits.push(lineBreak(hardBreak));
  }
  if (!edits.length) return;
  return { edits, lineEnds };
}

function layoutMetrics(
  paragraph: HTMLElement,
  style: CSSStyleDeclaration,
  measurement: MeasurementStyle,
) {
  const em = Number.parseFloat(style.fontSize);
  const hanWidth = textWidth('汉', measurement) || em;
  const leftInset = paragraph.clientLeft + Number.parseFloat(style.paddingLeft);
  return { em, hanWidth, leftInset };
}

function measureLineEnds(
  paragraph: HTMLElement,
  width: number,
  leftInset: number,
  plan: NonNullable<ReturnType<typeof planRuns>>,
) {
  const right = paragraph.getBoundingClientRect().left + leftInset + width;
  let misalignment = 0;
  for (const { node, justified } of plan.lineEnds) {
    const offset = node.getBoundingClientRect().right - right;
    if (offset > 1) return undefined;
    if (justified) misalignment = Math.max(misalignment, Math.abs(offset));
  }
  return misalignment;
}

function rememberLayout(
  paragraph: HTMLElement,
  state: Paragraph,
  restore: () => void,
) {
  state.restore = () => {
    restore();
    paragraph.classList.remove('blog-typeset');
  };
}

function typeset(paragraph: HTMLElement, state: Paragraph) {
  state.restore?.();
  delete state.restore;
  if (!state.width || !paragraph.isConnected) return;
  const style = getComputedStyle(paragraph);
  const measurement = measurementStyle(style);
  const firstMeasurement = !state.runs;
  state.runs ??= readRuns(paragraph, style, measurement);
  if (!state.runs) return;

  const { em, hanWidth, leftInset } = layoutMetrics(
    paragraph,
    style,
    measurement,
  );
  paragraph.classList.add('blog-typeset');
  // Match the browser's punctuation advance when it differs from Canvas.
  if (firstMeasurement) state.runs = measureInBrowser(state.runs, true);
  /** Render, rejecting overflow, and report how far justified lines miss the edge. */
  const render = (
    runs: Run[],
  ): { restore: () => void; misalignment: number } | undefined => {
    const plan = planRuns(runs, state.width, em, hanWidth);
    if (!plan) return undefined;
    const restore = applyEdits(plan.edits);
    const misalignment = measureLineEnds(
      paragraph,
      state.width,
      leftInset,
      plan,
    );
    if (misalignment !== undefined) return { restore, misalignment };
    restore();
    return undefined;
  };

  let rendered = render(state.runs);
  if (!rendered || rendered.misalignment > 0.5) {
    // CSS shaping and Canvas measurement can differ, which overflows lines
    // or leaves them short of the edge. Retry with the widths the browser
    // actually lays out, and keep whichever aligns better.
    const canvasMisalignment = rendered?.misalignment;
    rendered?.restore();
    const browserRuns = measureInBrowser(state.runs);
    rendered = render(browserRuns);
    if (
      rendered &&
      (canvasMisalignment === undefined ||
        rendered.misalignment <= canvasMisalignment)
    ) {
      state.runs = browserRuns;
    } else if (canvasMisalignment !== undefined) {
      rendered?.restore();
      rendered = render(state.runs);
    }
  }
  const restore = rendered?.restore;
  if (!restore) {
    paragraph.classList.remove('blog-typeset');
    return;
  }
  rememberLayout(paragraph, state, restore);
}

type ResizeTarget = {
  paragraph: HTMLElement;
  state: Paragraph;
  runs: Run[];
};

function typesetResized(targets: ResizeTarget[]) {
  // Restore the source text in every paragraph before reading unstyled metrics.
  for (const { state } of targets) {
    state.restore?.();
    delete state.restore;
  }
  const measured = targets.map((target) => {
    const style = getComputedStyle(target.paragraph);
    return {
      ...target,
      ...layoutMetrics(target.paragraph, style, measurementStyle(style)),
    };
  });
  // Planning reads inline styles but only creates detached edits.
  for (const { paragraph } of measured) paragraph.classList.add('blog-typeset');
  const planned = measured.map((target) => ({
    ...target,
    plan: planRuns(target.runs, target.state.width, target.em, target.hanWidth),
  }));
  const rendered = planned.map((target) => ({
    ...target,
    restore: target.plan && applyEdits(target.plan.edits),
  }));
  // Measure all line ends before any fallback writes to the live DOM.
  const checked = rendered.map((target) => ({
    ...target,
    misalignment:
      target.plan &&
      measureLineEnds(
        target.paragraph,
        target.state.width,
        target.leftInset,
        target.plan,
      ),
  }));
  for (const { paragraph, state, restore, misalignment } of checked) {
    if (restore && misalignment !== undefined && misalignment <= 0.5) {
      rememberLayout(paragraph, state, restore);
    } else {
      restore?.();
      paragraph.classList.remove('blog-typeset');
      typeset(paragraph, state);
    }
  }
}

function wrapListItemText(item: HTMLElement) {
  const runs: ChildNode[][] = [];
  let inlineNodes: ChildNode[] = [];
  const endRun = () => {
    if (inlineNodes.some((node) => han.test(node.textContent ?? '')))
      runs.push(inlineNodes);
    inlineNodes = [];
  };

  // Leave nested lists and paragraphs in place so each gets its own width.
  for (const node of item.childNodes) {
    if (
      node instanceof Element &&
      (!node.matches(`br, ${inlineTags}, ${atomicTags}`) ||
        node.matches(excluded))
    ) {
      endRun();
    } else {
      inlineNodes.push(node);
    }
  }
  endRun();
  return runs.map((nodes) => {
    const paragraph = document.createElement('span');
    paragraph.className = 'blog-typeset-list-text';
    paragraph.setAttribute('data-blog-typeset-edit', '');
    nodes[0]!.before(paragraph);
    paragraph.append(...nodes);
    return paragraph;
  });
}

function selectedTextRects(range: Range, paragraph: HTMLElement) {
  const clipped = range.cloneRange();
  if (!paragraph.contains(range.startContainer)) clipped.setStart(paragraph, 0);
  if (!paragraph.contains(range.endContainer))
    clipped.setEnd(paragraph, paragraph.childNodes.length);
  return [...clipped.getClientRects()].filter(({ width }) => width > 0);
}

type SelectionLineBox = { top: number; height: number };
type SelectionSpan = { left: number; right: number };

function codeSelectionBackground(
  code: HTMLElement,
  selectedSpans: (rect: DOMRect) => SelectionSpan[],
) {
  const fragments = [...code.getClientRects()];
  if (fragments.length > 1 && getComputedStyle(code).direction === 'rtl')
    fragments.reverse();
  const spans: SelectionSpan[] = [];
  let offset = 0;
  // A sliced inline background is painted on the unbroken box, then split
  // across lines. Translate each selected fragment into that coordinate space.
  for (const rect of fragments) {
    for (const span of selectedSpans(rect)) {
      const left = Math.max(span.left, rect.left);
      const right = Math.min(span.right, rect.right);
      if (right > left) {
        spans.push({
          left: offset + (left - rect.left),
          right: offset + (right - rect.left),
        });
      }
    }
    offset += rect.width;
  }

  if (!spans.length) return;
  const color = 'var(--blog-code-background)';
  const stops: string[] = ['transparent 0px'];
  let end = 0;
  for (const { left, right } of spans.sort((a, b) => a.left - b.left)) {
    if (right <= end) continue;
    if (left > end) {
      stops.push(`${color} ${end}px ${left}px`);
      end = left;
    }
    stops.push(`transparent ${end}px ${right}px`);
    end = right;
  }
  if (end < offset) stops.push(`${color} ${end}px`);
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

function measureSelectionLineBoxes(
  markers: HTMLElement[],
  paragraphTop: number,
) {
  // Chromium paints selection across the actual line box, including extra
  // height contributed by inline elements. Locate its edges using zero-sized
  // probes that sit on the same line and add no text or spacing.
  const probes = markers.map((marker) => {
    const top = document.createElement('span');
    top.style.cssText =
      'display:inline-block;width:0;height:0;vertical-align:top';
    const bottom = top.cloneNode() as HTMLElement;
    bottom.style.verticalAlign = 'bottom';
    marker.append(top, bottom);
    return { top, bottom };
  });
  const bounds = probes.map(({ top, bottom }) => {
    const start = top.getBoundingClientRect().top;
    const end = bottom.getBoundingClientRect().top;
    return { top: start - paragraphTop, height: end - start };
  });
  for (const { top, bottom } of probes) {
    top.remove();
    bottom.remove();
  }
  return bounds;
}

function selectionBackground(
  paragraph: HTMLElement,
  ranges: Range[],
  lineBoxCache: WeakMap<HTMLElement, SelectionLineBox[]> | undefined,
  selectedCodeBackgrounds: Map<HTMLElement, string>,
) {
  const box = paragraph.getBoundingClientRect();
  const markers = [
    ...paragraph.querySelectorAll<HTMLElement>('.blog-typeset-line-end'),
  ];
  const [firstMarker] = markers;
  if (!firstMarker) return '';
  let lineBoxes = lineBoxCache?.get(firstMarker);
  if (lineBoxCache && !lineBoxes) {
    lineBoxes = measureSelectionLineBoxes(markers, box.top);
    lineBoxCache.set(firstMarker, lineBoxes);
  }
  const lines = markers.map((marker, index) => {
    const rect = marker.getBoundingClientRect();
    const lineBox = lineBoxes?.[index];
    const top = lineBox ? box.top + lineBox.top : rect.top;
    const height = lineBox?.height ?? 0;
    return {
      center: lineBox ? top + height / 2 : rect.top + rect.height / 2,
      top,
      height,
    };
  });

  // Use the actual line markers so a fragment with different font metrics
  // (such as Latin text or a superscript) still shares its line's background.
  const lineFor = (rect: DOMRect) => {
    const center = rect.top + rect.height / 2;
    return lines.reduce((nearest, candidate) =>
      Math.abs(candidate.center - center) < Math.abs(nearest.center - center)
        ? candidate
        : nearest,
    );
  };
  if (!lineBoxes) {
    // Firefox follows the text bounds. Use the tallest text rectangle on each
    // full line so its band stays steady as the selection crosses fonts.
    const paragraphRange = document.createRange();
    paragraphRange.selectNodeContents(paragraph);
    for (const rect of selectedTextRects(paragraphRange, paragraph)) {
      const line = lineFor(rect);
      if (rect.height > line.height) {
        line.top = rect.top;
        line.height = rect.height;
      }
    }
  }

  const selectedLines = new Map<(typeof lines)[number], SelectionSpan[]>();
  const layers: string[] = [];
  for (const range of ranges) {
    const bounds = new Map<(typeof lines)[number], SelectionSpan>();
    for (const rect of selectedTextRects(range, paragraph)) {
      const line = lineFor(rect);
      const current = bounds.get(line);
      if (current) {
        current.left = Math.min(current.left, rect.left);
        current.right = Math.max(current.right, rect.right);
      } else {
        bounds.set(line, { left: rect.left, right: rect.right });
      }
    }
    for (const [line, span] of bounds) {
      const spans = selectedLines.get(line);
      if (spans) spans.push(span);
      else selectedLines.set(line, [span]);
      const { left, right } = span;
      const x = left - box.left - paragraph.clientLeft;
      const y = line.top - box.top - paragraph.clientTop;
      layers.push(
        `linear-gradient(var(--blog-selection-color, Highlight) 0 0) ${x}px ${y}px / ${right - left}px ${line.height}px no-repeat`,
      );
    }
  }
  for (const code of paragraph.querySelectorAll<HTMLElement>('code')) {
    const background = codeSelectionBackground(
      code,
      (rect) => selectedLines.get(lineFor(rect)) ?? [],
    );
    if (background) selectedCodeBackgrounds.set(code, background);
  }
  return layers.join(', ');
}

function clearSelectionBackground(paragraph: HTMLElement) {
  paragraph.classList.remove(
    'blog-selection-painted',
    'blog-selection-inactive',
  );
  paragraph.style.removeProperty('--blog-selection-background');
}

export function setupBlogTypography(popover?: HTMLElement) {
  if (!segmenter || typeof ResizeObserver !== 'function') return;
  const paragraphs = new Map<HTMLElement, Paragraph>();
  const pending = new Set<HTMLElement>();
  // Apple WebKit already fills internal selection gaps. Painting them again
  // would compound its translucent native highlight.
  const paintSelection = !CSS.supports(
    'color',
    '-apple-system-selected-content-background',
  );
  // New layouts replace the markers, invalidating any measured line boxes.
  const lineBoxCache =
    paintSelection && !CSS.supports('-moz-appearance', 'none')
      ? new WeakMap<HTMLElement, SelectionLineBox[]>()
      : undefined;
  let selectedParagraphs = new Map<HTMLElement, string>();
  let selectedCodeBackgrounds = new Map<HTMLElement, string>();
  const updateSelectionFocus = () => {
    const inactive = !document.hasFocus();
    for (const paragraph of selectedParagraphs.keys())
      paragraph.classList.toggle('blog-selection-inactive', inactive);
  };
  const updateSelectionBackground = () => {
    if (!paintSelection) return;
    const selection = document.getSelection();
    const next = new Map<HTMLElement, string>();
    const nextCodeBackgrounds = new Map<HTMLElement, string>();
    if (selection && !selection.isCollapsed) {
      const ranges = Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index),
      );
      for (const paragraph of paragraphs.keys()) {
        if (!paragraph.classList.contains('blog-typeset')) continue;
        const overlapping = ranges.filter((range) =>
          range.intersectsNode(paragraph),
        );
        if (!overlapping.length) continue;
        const background = selectionBackground(
          paragraph,
          overlapping,
          lineBoxCache,
          nextCodeBackgrounds,
        );
        if (background) next.set(paragraph, background);
      }
    }
    for (const paragraph of selectedParagraphs.keys())
      if (!next.has(paragraph)) clearSelectionBackground(paragraph);
    for (const [paragraph, background] of next) {
      if (selectedParagraphs.get(paragraph) === background) continue;
      paragraph.style.setProperty('--blog-selection-background', background);
      paragraph.classList.add('blog-selection-painted');
    }
    for (const code of selectedCodeBackgrounds.keys())
      if (!nextCodeBackgrounds.has(code))
        code.style.removeProperty('--blog-code-selection-background');
    for (const [code, background] of nextCodeBackgrounds)
      if (selectedCodeBackgrounds.get(code) !== background)
        code.style.setProperty('--blog-code-selection-background', background);
    selectedParagraphs = next;
    selectedCodeBackgrounds = nextCodeBackgrounds;
    updateSelectionFocus();
  };
  let frame = 0;
  const enqueue = (paragraph: HTMLElement) => {
    pending.add(paragraph);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const resized: ResizeTarget[] = [];
      for (const paragraph of pending) {
        const state = paragraphs.get(paragraph)!;
        if (state.runs && state.restore && state.width && paragraph.isConnected)
          resized.push({ paragraph, state, runs: state.runs });
        else typeset(paragraph, state);
      }
      typesetResized(resized);
      pending.clear();
      updateSelectionBackground();
    });
  };
  const observer = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const paragraph = target as HTMLElement;
      const state = paragraphs.get(paragraph);
      if (!state || state.width === contentRect.width) continue;
      state.width = contentRect.width;
      enqueue(paragraph);
    }
  });
  const candidates = popover
    ? popover.querySelectorAll<HTMLElement>('p, li')
    : document.querySelectorAll<HTMLElement>(
        '[data-blog-typography] :is(p, li)',
      );
  const listParagraphs: HTMLElement[] = [];
  const observe = (paragraph: HTMLElement) => {
    paragraph.classList.add('blog-typeset-wrap');
    paragraphs.set(paragraph, { width: 0 });
    observer.observe(paragraph);
  };
  for (const candidate of candidates) {
    const ancestor = candidate.closest(excluded);
    if (ancestor && ancestor !== popover) continue;
    if (candidate.matches('li')) {
      // A block inside an inside-marker list item would move its text
      // below the marker.
      if (getComputedStyle(candidate).listStylePosition !== 'outside') continue;
      for (const paragraph of wrapListItemText(candidate)) {
        listParagraphs.push(paragraph);
        observe(paragraph);
      }
    } else if (han.test(candidate.textContent)) {
      observe(candidate);
    }
  }
  if (!paragraphs.size) return;

  if (paintSelection) {
    document.addEventListener('selectionchange', updateSelectionBackground);
    document.addEventListener('visibilitychange', updateSelectionFocus);
    window.addEventListener('focus', updateSelectionFocus);
    window.addEventListener('blur', updateSelectionFocus);
  }
  // Browser font caches must be invalidated when a web font replaces its fallback.
  const refreshFonts = () => {
    clearCache();
    measuredWidths.clear();
    measuredInk.clear();
    for (const [paragraph, state] of paragraphs) {
      delete state.runs;
      enqueue(paragraph);
    }
  };
  document.fonts.addEventListener('loadingdone', refreshFonts);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener('selectionchange', updateSelectionBackground);
    document.removeEventListener('visibilitychange', updateSelectionFocus);
    window.removeEventListener('focus', updateSelectionFocus);
    window.removeEventListener('blur', updateSelectionFocus);
    for (const paragraph of selectedParagraphs.keys())
      clearSelectionBackground(paragraph);
    for (const code of selectedCodeBackgrounds.keys())
      code.style.removeProperty('--blog-code-selection-background');
    document.fonts.removeEventListener('loadingdone', refreshFonts);
    for (const [paragraph, state] of paragraphs) {
      state.restore?.();
      paragraph.classList.remove('blog-typeset-wrap');
    }
    for (const paragraph of listParagraphs)
      paragraph.replaceWith(...paragraph.childNodes);
  };
}

import presetSodesu from 'sodesu-comment/preset';
import safeList from 'sodesu-comment/safeList';
import {
  defineConfig,
  presetAttributify,
  presetIcons,
  presetTypography,
  presetWind3,
  transformerDirectives,
  transformerVariantGroup,
} from 'unocss';
import { useMiSans } from './src/config';

const sansFont = [
  'Chinese Quotes',
  'Inter var',
  'Inter',
  'ui-sans-serif',
  'system-ui',
  '-apple-system',
  'BlinkMacSystemFont',
  'Segoe UI',
  'Roboto',
  'Helvetica Neue',
  'Helvetica',
  'Arial',
  'Noto Sans',
  'sans-serif',
  'Apple Color Emoji',
  'Segoe UI Emoji',
  'Segoe UI Symbol',
  'Noto Color Emoji',
];

if (useMiSans) sansFont.unshift('MiSans');

export default defineConfig({
  content: { filesystem: ['src/**/*.{md,mdx,astro,ts,svelte}'] },
  presets: [
    presetWind3(),
    presetAttributify(),
    presetTypography({
      cssExtend: {
        'code::before': { content: 'none' },
        'code::after': { content: 'none' },
        'blockquote *::before, blockquote *::after': {
          content: 'none',
        },
        p: { 'white-space': 'pre-line' },
      },
    }),
    presetIcons(),
    presetSodesu(),
  ],
  safelist: [
    ...safeList,
    'blog-typeset',
    'blog-typeset-wrap',
    'blog-typeset-list-text',
    'blog-compressed-punctuation',
    'blog-selection-painted',
    'blog-selection-inactive',
    'print:hidden',
    "after:content-['-']",
    'after:generated-newline',
    'after:blog-link-spacing',
  ],
  transformers: [transformerDirectives(), transformerVariantGroup()],
  rules: [
    [
      'shadow-app',
      {
        'box-shadow':
          '0 4px 10px rgba(0, 0, 0, 0.05), 0 0 1px rgba(0, 0, 0, 0.1)',
      },
    ],
    ['pre-wrap', { 'white-space': 'pre-wrap' }],
    // A preserved newline in generated content forces a line break that is
    // not copied with the selection.
    ['generated-newline', { content: '"\\a"', 'white-space': 'pre' }],
    [
      'blog-link-spacing',
      {
        content: '"\\a0"',
        // Chromium skips zero-size text when drawing the underline.
        'font-family': 'monospace',
        'font-size': '1px',
        color: 'transparent',
        'letter-spacing': '0',
        'word-spacing': 'calc(var(--blog-link-spacing) - 1ch)',
      },
    ],
  ],
  shortcuts: {
    card: 'bg-white dark:bg-stone-800 rounded-md shadow-app',
    // Use one background per selected line while leaving the browser's
    // selection, text and decorations in place.
    'blog-selection-painted': [
      '[@media_screen_and_(forced-colors:none)]:(relative isolate)',
      "[@media_screen_and_(forced-colors:none)]:before:(absolute inset-0 -z-1 pointer-events-none !content-[''] [background:var(--blog-selection-background)])",
    ],
    'blog-selection-inactive':
      '[--blog-selection-color:color-mix(in_srgb,gray_30%,transparent)]',
    'blog-typeset-list-text': '[@media_screen]:block',
    'blog-typeset-wrap': '[@media_screen]:[overflow-wrap:anywhere]',
    // Scale the selectable text box to match its trimmed advance. Invert
    // that transform on the visible glyph to preserve its shape.
    'blog-compressed-punctuation': [
      '[@media_screen]:(inline-block relative [margin-inline-end:var(--blog-punctuation-trim)] [transform:scaleX(var(--blog-punctuation-scale))] origin-left [text-decoration:var(--blog-punctuation-decoration,none)] [-webkit-text-fill-color:transparent])',
      '[@media_screen]:before:(absolute start-[var(--blog-glyph-offset)] pointer-events-none select-none [transform:scaleX(var(--blog-glyph-scale))] origin-left [-webkit-text-fill-color:currentColor])',
      '[@media_screen]:before:![content:attr(data-blog-glyph)_/_""]',
      // Firefox uses the selection color to paint the transparent source glyph.
      '[@media_screen]:[&::selection]:[color:transparent]',
    ],
    'blog-typeset': [
      '[@media_screen]:!whitespace-nowrap',
      '[@media_screen]:[text-autospace:no-autospace]',
      // Use additive advances for the individually measured layout tokens.
      '[@media_screen]:[font-kerning:none]',
      '[@media_screen]:[text-spacing-trim:space-all]',
      '[@media_screen]:[&_code]:!whitespace-pre',
      '[@supports_not_(color:-apple-system-selected-content-background)]:[@media_screen_and_(forced-colors:none)]:[&::selection]:[background-color:transparent]',
      '[@supports_not_(color:-apple-system-selected-content-background)]:[@media_screen_and_(forced-colors:none)]:[&_*::selection]:[background-color:transparent]',
    ],
  },
  layers: { shortcuts: -1 },
  theme: {
    fontFamily: {
      sans: sansFont,
    },
  },
});

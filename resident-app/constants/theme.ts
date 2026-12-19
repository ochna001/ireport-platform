/**
 * Below are the colors that are used in the app. The colors are defined in the light and dark mode.
 * There are many other ways to style your app. For example, [Nativewind](https://www.nativewind.dev/), [Tamagui](https://tamagui.dev/), [unistyles](https://reactnativeunistyles.vercel.app), etc.
 */

import { Platform } from 'react-native';

import { DesignRadius, DesignStatus } from './designTokens';

const tintColorLight = '#0a7ea4';
const tintColorDark = '#fff';

export const Colors = {
  light: {
    text: '#11181C',
    background: '#fff',
    tint: tintColorLight,
    icon: '#687076',
    tabIconDefault: '#687076',
    tabIconSelected: tintColorLight,
  },
  dark: {
    text: '#ECEDEE',
    background: '#151718',
    tint: tintColorDark,
    icon: '#9BA1A6',
    tabIconDefault: '#9BA1A6',
    tabIconSelected: tintColorDark,
  },
};

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    serif: "Georgia, 'Times New Roman', serif",
    rounded: "'SF Pro Rounded', 'Hiragino Maru Gothic ProN', Meiryo, 'MS PGothic', sans-serif",
    mono: "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  },
});

// ── Kimi design tokens ──────────────────────────────────────────────────
// Derived from the Kimi design system (references/tokens.json), mapped onto
// the iReport brand palette.
//
// Ownership:
// - constants/colors.ts keeps the product brand palette (teal primary, mint
//   background, agency identity colors).
// - The tokens below own neutral label colors, fills, separators, typography
//   (typography.ui.*), radius, spacing, and semantic status colors.
//
// Principles applied: Quiet Utility (calm neutral surfaces, brand color only
// where it carries meaning), Token First (no arbitrary hex values in screens),
// Typography For Reading And UI (mobile uses typography.ui.* scale).

export const Type = {
  pageTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700' as const },
  screenSubtitle: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
  t2: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
  t2Emphasized: { fontSize: 16, lineHeight: 24, fontWeight: '500' as const },
  b1: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
  b1Emphasized: { fontSize: 16, lineHeight: 24, fontWeight: '600' as const },
  b2: { fontSize: 14, lineHeight: 20, fontWeight: '400' as const },
  b2Emphasized: { fontSize: 14, lineHeight: 20, fontWeight: '500' as const },
  c1: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
  c1Emphasized: { fontSize: 13, lineHeight: 18, fontWeight: '600' as const },
  c2: { fontSize: 12, lineHeight: 16, fontWeight: '400' as const },
  c2Emphasized: { fontSize: 12, lineHeight: 16, fontWeight: '600' as const },
};

// Radii mirror the design artifact's component rules (see designTokens.ts).
export const Radius = {
  xxs: 4,
  sm: DesignRadius.thumb,   // 9  — .thumb
  md: DesignRadius.sm,      // 10 — .ebar / .acc / .search / .seg
  lg: DesignRadius.md,      // 12 — buttons / .mini-card
  xl: DesignRadius.xl,      // 16 — .brand-block
  card: DesignRadius.lg,    // 14 — .rcard
  full: DesignRadius.full,
};

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
};

export const Label = {
  primary: 'rgba(0, 0, 0, 0.9)',
  secondary: 'rgba(0, 0, 0, 0.68)',
  tertiary: 'rgba(0, 0, 0, 0.58)',
  quaternary: 'rgba(0, 0, 0, 0.45)',
};

export const Fill = {
  f1: 'rgba(0, 0, 0, 0.03)',
  f2: 'rgba(0, 0, 0, 0.05)',
  f3: 'rgba(0, 0, 0, 0.15)',
};

export const Separator = 'rgba(0, 0, 0, 0.13)';

// Status colours are the design artifact's ramp (`--amber`, `--blue`, `--teal`,
// `--green`, `--slate`, `--red`), not an independent palette.
export const Status = {
  danger: DesignStatus.red.fg,
  positive: DesignStatus.green.fg,
  orange: DesignStatus.amber.fg,
  yellow: DesignStatus.amber.fg,
  purple: DesignStatus.queued.fg,
  blue: DesignStatus.blue.fg,
  // Responders en route / response in progress — approved resident vocabulary
  teal: DesignStatus.teal.fg,
  // Closed / archived terminal state
  slate: DesignStatus.slate.fg,
};

// Tinted status backgrounds — the `-bg` half of each design pair.
export const Tint = {
  danger: DesignStatus.red.bg,
  orange: DesignStatus.amber.bg,
  green: DesignStatus.green.bg,
  yellow: DesignStatus.amber.bg,
  blue: DesignStatus.blue.bg,
  teal: DesignStatus.teal.bg,
  slate: DesignStatus.slate.bg,
  queued: DesignStatus.queued.bg,
};

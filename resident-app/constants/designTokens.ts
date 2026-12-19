/**
 * Design tokens transcribed one-to-one from `outputs/resident-app-ui-redesign.html`.
 *
 * The artifact declares its palette as CSS custom properties on `#ui-redesign`
 * and states: "React Native mapping: theme object with the same names."
 * This file IS that object. Names match the CSS variables exactly (minus the
 * `--` prefix) so a value can be traced back to the mockup without guessing.
 *
 * Rule: screens must not invent hex values. If a colour is needed and it is not
 * here, it is not in the design.
 */

/** `#ui-redesign{--brand:…}` — the base palette. */
export const Design = {
  /** --brand: deep green identity. Dark surfaces, primary text accents. */
  brand: '#173f36',
  /** --accent: action green. Filled buttons, FAB, links, active marks. */
  accent: '#0f6e56',
  /** --ink: default body text. */
  ink: '#182430',
  /** --muted: secondary / metadata text. */
  muted: '#57636f',
  /** --line: hairline borders on cards and separators. */
  line: '#e2e8ec',
  /** --card: elevated surface. */
  card: '#ffffff',
  /** --bg: app background. */
  bg: '#f3f5f4',
  /** `.phone` surface behind the screen content. */
  phone: '#f6f7f6',
  /** `.p-nav div` inactive label/icon. */
  navMuted: '#8a949e',
  /** `.search` / `.field` placeholder. */
  placeholder: '#93a09a',
  /** `.seg` and inactive detail-tab surface. */
  control: '#eef1ef',
  /** `.composer .field` surface. */
  input: '#f1f4f2',
  /** `.thumb` evidence placeholder. */
  evidence: '#43554e',
} as const;

/**
 * Status ramp. Each entry pairs the foreground (`--amber`) with its tinted
 * background (`--amber-bg`) exactly as the `.st.*` / `.chip.*` rules do.
 */
export const DesignStatus = {
  amber: { fg: '#854f0b', bg: '#faeeda' },
  blue: { fg: '#185fa5', bg: '#e6f1fb' },
  teal: { fg: '#0f6e56', bg: '#e1f5ee' },
  green: { fg: '#3b6d11', bg: '#eaf3de' },
  slate: { fg: '#444441', bg: '#f1efe8' },
  red: { fg: '#a32d2d', bg: '#fcebeb' },
  /** `.st.queued` — offline/draft, declared inline in the artifact. */
  queued: { fg: '#5b45a1', bg: '#efe9f7' },
} as const;

export type DesignStatusTone = keyof typeof DesignStatus;

/** Agency chips: `.chip.bfp`, `.chip.mdrrmo`, `.chip.unknown`. */
export const DesignChip = {
  bfp: { fg: DesignStatus.red.fg, bg: DesignStatus.red.bg },
  mdrrmo: { fg: '#8a5a13', bg: '#fdf0e2' },
  unknown: { fg: DesignStatus.slate.fg, bg: DesignStatus.slate.bg },
} as const;

export type DesignChipTone = keyof typeof DesignChip;

/** Radii taken from the mockup's component rules. */
export const DesignRadius = {
  /** .thumb small media */
  thumb: 9,
  /** .ebar, .acc, .search, .seg */
  sm: 10,
  /** .btn-primary, .btn-ghost, .mini-card */
  md: 12,
  /** .rcard */
  lg: 14,
  /** .brand-block */
  xl: 16,
  /** pills, chips, FAB */
  full: 999,
} as const;

/** Borders used by ghost buttons and the emergency bar. */
export const DesignBorder = {
  /** .btn-ghost border colour */
  ghost: '#c7d2cc',
  /** .ebar border colour */
  emergency: '#f0d4d4',
  /** .ebar small text */
  emergencySub: '#9c8a8a',
} as const;

// Color palette mapped one-to-one from `outputs/resident-app-ui-redesign.html`.
// The canonical token names live in constants/designTokens.ts; this object is the
// product-facing alias layer so the ~30 existing screens inherit the redesign
// palette without a rename sweep.
import { Design, DesignBorder, DesignStatus } from './designTokens';

export const Colors = {
  primary: Design.accent,      // --accent #0f6e56 — filled actions, FAB, links
  secondary: Design.brand,     // --brand  #173f36 — dark brand surfaces
  accent: Design.accent,       // kept as an alias; the design has no coral accent
  background: Design.bg,       // --bg     #f3f5f4
  surface: Design.card,        // --card   #ffffff
  surfaceMuted: '#eef1ef',     // .seg / .ptabs resting fill
  border: Design.line,         // --line   #e2e8ec
  borderGhost: DesignBorder.ghost, // .btn-ghost border #c7d2cc
  text: {
    primary: Design.ink,       // --ink    #182430
    secondary: Design.muted,   // --muted  #57636f
    light: '#8a949e',          // .p-nav resting label — metadata only
    onBrand: '#FFFFFF',
  },
  white: '#FFFFFF',
  black: '#000000',

  // Semantic colors — foregrounds from the design status ramp
  success: DesignStatus.green.fg,   // --green  #3b6d11
  error: DesignStatus.red.fg,       // --red    #a32d2d
  warning: DesignStatus.amber.fg,   // --amber  #854f0b
  info: DesignStatus.blue.fg,       // --blue   #185fa5

  // Agency colors — .chip.* rules from the design
  agencies: {
    pnp: Design.brand,              // PNP - brand green
    bfp: DesignStatus.red.fg,       // BFP - .chip.bfp
    pdrrmo: '#8a5a13',              // PDRRMO - .chip.mdrrmo
    mdrrmo: '#8a5a13',              // MDRRMO - same agency
  },
};

// Alternative color schemes for customization
export const ColorSchemes = {
  default: {
    primary: Design.accent,
    secondary: Design.brand,
    accent: Design.accent,
    background: Design.bg,
  },
  green: {
    primary: '#16a34a',
    secondary: '#22c55e',
    accent: '#86efac',
    background: '#f0fdf4',
  },
  blue: {
    primary: '#2563eb',
    secondary: '#3b82f6',
    accent: '#93c5fd',
    background: '#eff6ff',
  },
  purple: {
    primary: '#7c3aed',
    secondary: '#8b5cf6',
    accent: '#c4b5fd',
    background: '#f5f3ff',
  },
};

export type ColorScheme = keyof typeof ColorSchemes;

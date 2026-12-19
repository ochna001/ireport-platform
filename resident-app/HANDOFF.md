# Handoff — Chatbot UI + My Reports Tab Redesign (Kimi Design System)

Date: 2026-07-20
Scope: `ireport_v1` (citizen mobile app, React Native / Expo)
Status: Complete. Lint clean, `tsc --noEmit` clean, 133/133 Jest tests pass.

## What was done

Restyled the chatbot ("Assistant" tab) and the "My Reports" tab following the
Kimi design system (principles: Quiet Utility, Token First, Semantic Hierarchy,
Platform Fit, Purposeful Motion). The app's brand palette (teal primary, mint
background, agency colors) was intentionally kept as product identity; the Kimi
token layer owns neutral surfaces, text colors, typography, radius, spacing,
and semantic status colors.

## Files changed

| File | Change |
|------|--------|
| `constants/theme.ts` | Extended (did NOT replace — original Expo `Colors`/`Fonts` exports preserved). Added `Type`, `Radius`, `Spacing`, `Label`, `Fill`, `Separator`, `Status`, `Tint`. |
| `app/(tabs)/chat-report.tsx` | Solid teal header → quiet white header (pageTitle type, hairline separator). Styles only; no logic touched. |
| `components/chat/ChatMessage.tsx` | Token radii/tints/typography; error/success/progress bubbles use `Tint.*` backgrounds with dark text; pressed feedback; MDRRMO badge contrast fix. |
| `components/chat/ChatInput.tsx` | 44px attach buttons, white input bar, focus ring on input, lucide `X` for preview removal, pressed/disabled states, a11y labels. |
| `components/chat/QuickReplies.tsx` | Pill chips (radius full), token type, neutral outline text, scale-0.97 pressed state. |
| `components/chat/GuestInfoCard.tsx` | Borderless white card, token type/radius/spacing, pressed states. |
| `app/(tabs)/reports.tsx` | Full restyle: status dot+label (was solid pills), lucide icons (was emoji), segmented sort control, `Tint.yellow` pending section, `Tint.blue` upgrade prompt, empty-state CTA to chat tab. |
| `src/__tests__/bugs/ai-routing-stall-visibility.exploration.test.ts` | Regex now accepts `Label.tertiary` as the `getStatusColor()` default (token equivalent of `Colors.text.secondary`). Bug-condition assertions unchanged. |

## Token mapping (Kimi → this codebase)

- Typography: `Type.*` = `typography.ui.*` (pageTitle 17/500, t2 16, b1 15, b2 14, c1 12, c2 10; Emphasized = weight 500).
- Radius: xxs 4 / sm 8 / md 10 / lg 12 / xl 16 / full 999 (RN pill).
- Spacing: 4 / 8 / 12 / 16 / 20 / 24 / 32.
- Text: `Label.primary` rgba(0,0,0,0.9), secondary 0.6, tertiary 0.45, quaternary 0.3.
- Surfaces: `Fill.f1–f3`, `Separator` rgba(0,0,0,0.13) (used at hairline width).
- Status: danger #ff3849, positive #16c456, orange #ff9500, purple #985ffb, blue #1783ff; `Tint.*` = 10–20% alpha backgrounds.
- Brand (unchanged): `constants/colors.ts` — primary #4A5F5C, background #E8F3F1, agency colors.

## Design decisions / recorded gaps

1. Brand palette stays outside the Kimi token set (existing product identity).
2. MDRRMO/PDRRMO peach (#F4B89A) fails contrast with white text → badges use
   dark text (`Label.primary`) on those agencies. Principle over token.
3. Error/success message text is `Label.primary` on tinted backgrounds
   (status-colored text on tint fails body-text contrast); status color is
   carried by the avatar icon and bubble tint.
4. Send-button disabled state keeps brand-primary at 35% opacity, mirroring
   the token's 40%-alpha disabled pattern.
5. Icons: project already standardized on `lucide-react-native` — kept it
   (project library takes precedence per icon-system rules).
6. Chat bubble padding (14px horizontal) retained as a chat-specific metric;
   no exact spacing token exists (mobile metrics gap).

## Verification

- `npm run lint` — clean
- `npx tsc --noEmit` — clean
- `npx jest` — 13 suites, 133/133 pass

Note: `npm` is not on the default PATH in Git Bash here; prefix commands with
`export PATH="/c/Program Files/nodejs:$PATH"`.

## Not changed (deliberately)

- All chat/bot logic, classification, submission, offline queue, and draft flows.
- `app/my-reports.tsx` (the pushed "report history" route, distinct from the tab)
  and `app/incident-details.tsx` — candidates for the same treatment next.
- `components/AppHeader.tsx` (shared across tabs).

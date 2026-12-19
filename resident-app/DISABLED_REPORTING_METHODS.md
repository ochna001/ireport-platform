# Disabled Reporting Methods

The app has 4 reporting methods. Only the **chatbot** is active. The other 3 are commented out (not deleted) and can be re-enabled by uncommenting the marked blocks.

## Active

### Chatbot (Assistant tab)
- **Screen:** `app/(tabs)/chat-report.tsx`
- **Entry:** Bottom tab "Assistant"
- **Flow:** User describes incident via chat (text + optional photo) → AI classifies → collects reporter info → submits

## Disabled

All disabled code is marked with `DISABLED: chatbot-only` comments.

### 1. Agency-Specific Manual Report (Home buttons)
- **Entry:** 3 colored buttons on Home screen (PNP / BFP / MDRRMO)
- **Flow:** Home → `/camera` → `/incident-form` → `/confirm-report` → `/report-success`
- **Files:** `app/camera.tsx`, `app/incident-form.tsx`, `app/confirm-report.tsx`, `app/report-success.tsx`
- **Disabled in:** `app/(tabs)/index.tsx` — buttons commented out, replaced with "Chat with Assistant" button

### 2. Fast Report (Floating widget)
- **Entry:** Floating action button (FAB) on every tab
- **Flow:** FAB → `/fast-report` → `/fast-report-summary` → `/report-success`
- **Files:** `components/FastReportWidget.tsx`, `app/fast-report.tsx`, `app/fast-report-summary.tsx`
- **Disabled in:** `app/(tabs)/_layout.tsx` — `<FastReportWidget />` commented out

### 3. Call Dispatch Center
- **Entry:** Teal button on Home screen
- **Flow:** Home → `/call-center` (LiveKit voice call with live transcript)
- **Files:** `app/call-center.tsx`
- **Disabled in:** `app/(tabs)/index.tsx` — button commented out

### 4. Saved Drafts (indirect)
- **Entry:** "Continue" button in My Reports → Saved Drafts section
- **Flow:** My Reports → `/incident-form` (loads saved draft)
- **Disabled in:** `app/(tabs)/reports.tsx` — drafts section and handlers commented out

## Re-enabling

Search for `DISABLED: chatbot-only` across the codebase. Each comment block contains the original code. Uncomment to restore.

Files that were commented, not deleted:
- `app/(tabs)/_layout.tsx` — FastReportWidget import + render
- `app/(tabs)/index.tsx` — handleReportPress, handleCallCenterPress, all 4 buttons
- `app/(tabs)/reports.tsx` — SavedDraft type import, draft destructuring, handleContinueDraft, handleDeleteDraft, drafts JSX section

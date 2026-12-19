/**
 * Guest-flow simulation for app/(tabs)/chat-report.tsx.
 *
 * The chat screen is React Native (needs a device/Expo to run), so this script
 * reproduces the exact control flow of handleSend() + parseAndSetReporterInfo()
 * for the `collect_info_upfront` step, using the REAL validation rules from
 * lib/inputValidation.ts. It runs the scripted actions of a first-time guest
 * user and asserts the outcome.
 *
 * It runs BOTH:
 *   - FIXED variant (parseAndSetReporterInfo returns ReporterInfo|null; caller
 *     branches on the return value)
 *   - BUGGY variant (old code: void return + `if (step === 'collect_info_upfront')`
 *     re-check against the closure-captured stale `step`)
 * to demonstrate the bug and prove the fix.
 *
 * Run:  node scripts/simulate-chat-guest-flow.mjs
 */

// ── Real validation rules (copied verbatim from lib/inputValidation.ts) ──
const normalizePhone = (v) => String(v || '').replace(/[^0-9]/g, '');
const isValidPhone = (v) => /^09\d{9}$/.test(normalizePhone(v));
const sanitizeName = (v) => String(v || '').trim().replace(/\s+/g, ' ');
const isValidPersonName = (v) => { const n = sanitizeName(v); return n.length >= 2 && n.length <= 100; };

// parseReporterInfo (verbatim logic from chat-report.tsx)
function parseReporterInfo(text) {
  const parts = text.split(/[,|\n]+/).map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length >= 3) {
    const phoneCandidate = parts[parts.length - 1];
    const ageCandidate = parts[parts.length - 2];
    const nameCandidate = parts.slice(0, parts.length - 2).join(', ');
    const phone = normalizePhone(phoneCandidate);
    const ageMatch = ageCandidate.match(/\d+/);
    const age = ageMatch ? ageMatch[0] : '';
    if (nameCandidate && age && isValidPhone(phone)) return { name: nameCandidate, age, phone };
  }
  const ageMatch = text.match(/\b(\d{1,3})\b/);
  const phoneMatch = text.match(/\b(09\d{9}|\+639\d{9})\b/);
  if (ageMatch && phoneMatch) {
    const age = ageMatch[1];
    const phone = normalizePhone(phoneMatch[0]);
    const name = text.replace(ageMatch[0], '').replace(phoneMatch[0], '').replace(/[,|\n]/g, ' ').trim();
    if (name && isValidPhone(phone)) return { name, age, phone };
  }
  return null;
}

// ── Minimal state-machine harness mirroring the component ────────────
function makeMachine({ buggy }) {
  const state = {
    step: 'greeting',
    reporterInfo: null,
    inputDisabled: false,
    pendingReportText: '',
    pendingReportImage: null,
    botMessages: [],
    classifyCalledWith: null, // <- the thing that must happen for the flow to work
  };
  const addBot = (t) => state.botMessages.push(t);

  // parseAndSetReporterInfo — FIXED returns info|null; BUGGY returns undefined
  function parseAndSetReporterInfo(text) {
    const parsed = parseReporterInfo(text);
    if (!parsed) { addBot('I could not read all three details...'); return buggy ? undefined : null; }
    if (!isValidPersonName(parsed.name)) { addBot('Please provide a valid full name...'); return buggy ? undefined : null; }
    const ageNum = parseInt(parsed.age, 10);
    if (!parsed.age || isNaN(ageNum) || ageNum < 13 || ageNum > 120) { addBot('The age must be between 13 and 120...'); return buggy ? undefined : null; }
    if (!isValidPhone(parsed.phone)) { addBot('Please provide a valid Philippine mobile number...'); return buggy ? undefined : null; }

    state.reporterInfo = parsed;
    if (state.step === 'collect_info_upfront') {
      addBot(`Thank you, ${parsed.name}. Now let me analyze your report...`);
      if (!buggy) state.step = 'classifying'; // FIX also advances step
      return buggy ? undefined : parsed;
    }
    return buggy ? undefined : parsed;
  }

  function classifyUserInput(text) { state.classifyCalledWith = text; state.step = 'confirm_classification'; }

  function handleSend(text) {
    if (state.inputDisabled) return;
    state.inputDisabled = true;

    // Guest first-report intercept
    if (state.step === 'greeting' && !state.reporterInfo) {
      state.pendingReportText = text;
      addBot('Before we proceed, I need your contact details...');
      state.step = 'collect_info_upfront';
      state.inputDisabled = false;
      return;
    }

    if (state.step === 'collect_info_upfront') {
      if (buggy) {
        // OLD BUGGY CODE: void call + stale-step recheck
        parseAndSetReporterInfo(text);
        if (state.step === 'collect_info_upfront') {
          // Always true right after the call in the real component (setStep is async,
          // and the void function never changed the closure-captured `step`).
          // -> classification branch is DEAD CODE; user is stuck.
        } else {
          const msg = state.pendingReportText; state.pendingReportText = '';
          classifyUserInput(msg);
        }
      } else {
        // FIXED CODE: branch on return value
        const parsed = parseAndSetReporterInfo(text);
        if (!parsed) { state.inputDisabled = false; }
        else {
          const msg = state.pendingReportText; state.pendingReportText = '';
          classifyUserInput(msg);
        }
      }
      return;
    }
  }

  return { state, handleSend };
}

// ── Scripted guest session ────────────────────────────────────────────
function runSession(label, buggy) {
  const { state, handleSend } = makeMachine({ buggy });
  handleSend('may sunog sa bahay namin tulong');          // 1. guest reports
  handleSend('Juan Dela Cruz, 34, 09171234567');          // 2. guest gives valid info
  return state;
}

let failures = 0;
function assert(name, cond, detail) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond ? '' : '  -> ' + JSON.stringify(detail)}`);
  if (!cond) failures++;
}

console.log('== FIXED variant: guest reports, provides info, expect classification to run ==');
const fixed = runSession('fixed', false);
assert('reporterInfo captured', fixed.reporterInfo && fixed.reporterInfo.name === 'Juan Dela Cruz', fixed.reporterInfo);
assert('classification WAS triggered with original report', fixed.classifyCalledWith === 'may sunog sa bahay namin tulong', fixed.classifyCalledWith);
assert('advanced past collect_info_upfront', fixed.step !== 'collect_info_upfront', fixed.step);
assert('input not left permanently disabled', fixed.inputDisabled === false || fixed.step === 'confirm_classification', fixed);

console.log('\n== BUGGY variant (pre-fix): same actions, expect DEAD-END ==');
const bug = runSession('buggy', true);
assert('BUG REPRODUCED: classification never triggered', bug.classifyCalledWith === null, bug.classifyCalledWith);
assert('BUG REPRODUCED: stuck in collect_info_upfront', bug.step === 'collect_info_upfront', bug.step);

console.log('\n== invalid-info retry (fixed): bad info keeps user in collect step, re-enables input ==');
const { state: retryState, handleSend: hs } = makeMachine({ buggy: false });
hs('may baha dito');                 // guest reports
hs('not valid info at all');         // invalid -> should re-prompt, stay, re-enable
assert('stays in collect_info_upfront on invalid', retryState.step === 'collect_info_upfront', retryState.step);
assert('input re-enabled for retry', retryState.inputDisabled === false, retryState.inputDisabled);
assert('classification not triggered on invalid info', retryState.classifyCalledWith === null, retryState.classifyCalledWith);

console.log('\n' + '='.repeat(50));
console.log(`RESULT: ${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}`);
process.exit(failures === 0 ? 0 : 1);

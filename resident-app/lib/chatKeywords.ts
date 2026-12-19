const EMERGENCY_KEYWORDS = [
  'sunog', 'nasusunog', 'apoy', 'fire', 'burning', 'smoke', 'usok',
  'aksidente', 'bangga', 'crash', 'accident', 'nabangga', 'hit and run', 'hit-and-run', 'nahit and run',
  'holdap', 'nakawan', 'magnanakaw', 'baril', 'saksak', 'patay', 'crime',
  'baha', 'flood', 'tubig', 'lumulubog',
  'lindol', 'earthquake', 'bagyo', 'typhoon', 'landslide', 'guho',
  'nasaktan', 'injured', 'sugatan', 'emergency', 'ambulansya', 'dugo',
  'tulong', 'saklolo', 'help',
];

const GREETING_PATTERNS = [
  /^(hi|hello|hey|good\s*(morning|afternoon|evening)|magandang(?:\s+(?:umaga|hapon|gabi))?|musta|kamusta)[\s.!]*$/i,
  /^(test|testing|sample)\b/i,
];

const CANCEL_PATTERNS = [
  /^(cancel|nevermind|never mind|start over|restart|stop|quit|back|reset|baliwala|wag na|huwag na|kanselahin)\b/i,
];

const HELP_PATTERNS = [
  /^(help|what can you do|commands|options|menu|ano ba to|paano)\b/i,
  /^(who are you|what are you|ano ka|sino ka)\b/i,
];

const CHANGE_PATTERNS = [
  /^(?:change|fix|update|edit|correct|baguhin|palitan)\s+(name|age|phone|contact)\s+(?:to|as|into|sa)\s+(.+)$/i,
  /^(?:change|fix|update|edit|correct|baguhin|palitan)\s+(.+)\s+(?:to|sa)\s+(name|age|phone|contact)$/i,
];

export type IntentType = 'emergency' | 'greeting' | 'cancel' | 'help' | 'change_field' | 'ambiguous' | 'status_lookup';

export function detectIntent(text: string): { intent: IntentType; field?: string; value?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { intent: 'ambiguous' };

  if (CANCEL_PATTERNS.some((p) => p.test(trimmed))) {
    return { intent: 'cancel' };
  }

  if (HELP_PATTERNS.some((p) => p.test(trimmed))) {
    return { intent: 'help' };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidPattern.test(trimmed)) {
    return { intent: 'status_lookup' };
  }

  const changeMatch0 = CHANGE_PATTERNS[0].exec(trimmed);
  if (changeMatch0) {
    return { intent: 'change_field', field: changeMatch0[1].toLowerCase(), value: changeMatch0[2] };
  }
  const changeMatch1 = CHANGE_PATTERNS[1].exec(trimmed);
  if (changeMatch1) {
    return { intent: 'change_field', field: changeMatch1[2].toLowerCase(), value: changeMatch1[1] };
  }

  if (GREETING_PATTERNS.some((p) => p.test(trimmed))) {
    return { intent: 'greeting' };
  }

  const lower = trimmed.toLowerCase();
  if (EMERGENCY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return { intent: 'emergency' };
  }

  if (trimmed.length < 5) {
    return { intent: 'ambiguous' };
  }

  return { intent: 'ambiguous' };
}

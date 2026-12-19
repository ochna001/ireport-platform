import { extractReferenceId, isIncidentReference, isShortId, isUUID } from '../../lib/referenceId';

describe('extractReferenceId', () => {
  const fullUUID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const shortHex = 'a1b2c3d4';

  it('extracts UUID from "Reference ID: <uuid>"', () => {
    expect(extractReferenceId(`Reference ID: ${fullUUID}`)).toBe(fullUUID);
  });

  it('extracts UUID from "ID: #<uuid>"', () => {
    expect(extractReferenceId(`ID: #${fullUUID}`)).toBe(fullUUID);
  });

  it('extracts raw UUID', () => {
    expect(extractReferenceId(fullUUID)).toBe(fullUUID);
  });

  it('extracts short hex (8 chars)', () => {
    expect(extractReferenceId(shortHex)).toBe(shortHex);
  });

  it('extracts and normalizes a public incident reference', () => {
    expect(extractReferenceId('Track report inc-2026-00001')).toBe('INC-2026-00001');
  });

  it('extracts short hex from "ID: #<short>"', () => {
    expect(extractReferenceId(`ID: #${shortHex}`)).toBe(shortHex);
  });

  it('extracts short hex from "Reference id: <short>"', () => {
    expect(extractReferenceId(`Reference id: ${shortHex}`)).toBe(shortHex);
  });

  it('extracts short hex from multi-line text', () => {
    expect(extractReferenceId(`Line1\nReference ID: ${shortHex}\nLine3`)).toBe(shortHex);
  });

  it('returns null for non-ID text', () => {
    expect(extractReferenceId('Hello, how are you?')).toBeNull();
  });

  it('returns null for text with no hex pattern', () => {
    expect(extractReferenceId('How do I check my report?')).toBeNull();
  });

  it('lowercases extracted UUID', () => {
    const mixed = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890';
    expect(extractReferenceId(mixed)).toBe(mixed.toLowerCase());
  });

  it('lowercases extracted short hex', () => {
    expect(extractReferenceId('ABCD1234')).toBe('abcd1234');
  });
});

describe('isIncidentReference', () => {
  it('accepts the public reference format case-insensitively', () => {
    expect(isIncidentReference('inc-2026-00001')).toBe(true);
  });

  it('rejects incomplete references', () => {
    expect(isIncidentReference('INC-2026-001')).toBe(false);
  });
});

describe('isUUID', () => {
  it('returns true for valid UUID', () => {
    expect(isUUID('a1b2c3d4-e5f6-7890-abcd-ef1234567890')).toBe(true);
  });

  it('returns false for short hex', () => {
    expect(isUUID('abcd1234')).toBe(false);
  });

  it('returns false for non-hex text', () => {
    expect(isUUID('hello-world')).toBe(false);
  });
});

describe('isShortId', () => {
  it('returns true for 8-char hex', () => {
    expect(isShortId('abcd1234')).toBe(true);
  });

  it('returns true for 4-char hex', () => {
    expect(isShortId('abcd')).toBe(true);
  });

  it('returns false for full UUID', () => {
    expect(isShortId('a1b2c3d4-e5f6-7890-abcd-ef1234567890')).toBe(false);
  });

  it('returns false for non-hex text', () => {
    expect(isShortId('hello')).toBe(false);
  });
});

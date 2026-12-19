import {
  createResidentDesignScale,
  RESIDENT_DESIGN_MAX_WIDTH,
  RESIDENT_DESIGN_REFERENCE_WIDTH,
} from '../../../lib/residentDesignScale';

describe('resident design scaling', () => {
  it('keeps HTML values unchanged at the 282px reference width', () => {
    const scale = createResidentDesignScale(RESIDENT_DESIGN_REFERENCE_WIDTH);
    expect(scale.factor).toBe(1);
    expect(scale.value(14)).toBe(14);
    expect(scale.font(11.5)).toBe(11.5);
  });

  it('scales the full composition proportionally', () => {
    const scale = createResidentDesignScale(564);
    expect(scale.factor).toBeCloseTo(RESIDENT_DESIGN_MAX_WIDTH / RESIDENT_DESIGN_REFERENCE_WIDTH);
    expect(scale.value(14)).toBe(21.5);
  });

  it('caps tablet scaling and preserves accessible targets', () => {
    const scale = createResidentDesignScale(1200);
    expect(scale.width).toBe(RESIDENT_DESIGN_MAX_WIDTH);
    expect(scale.touch(16)).toBe(44);
    expect(scale.touch(48, 48)).toBeGreaterThanOrEqual(48);
  });
});

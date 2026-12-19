export const RESIDENT_DESIGN_REFERENCE_WIDTH = 282;
export const RESIDENT_DESIGN_MAX_WIDTH = 430;

export interface ResidentDesignScale {
  width: number;
  factor: number;
  value: (referencePixels: number) => number;
  font: (referencePixels: number) => number;
  touch: (referencePixels?: number, minimum?: number) => number;
}

const roundHalf = (value: number) => Math.round(value * 2) / 2;

/**
 * Maps the 282px HTML phone reference proportionally onto a native screen.
 * Tablets are capped so the phone composition does not inflate into a desktop UI.
 */
export function createResidentDesignScale(screenWidth: number): ResidentDesignScale {
  const width = Math.min(Math.max(screenWidth, 1), RESIDENT_DESIGN_MAX_WIDTH);
  const factor = width / RESIDENT_DESIGN_REFERENCE_WIDTH;
  const value = (referencePixels: number) => roundHalf(referencePixels * factor);

  return {
    width,
    factor,
    value,
    font: value,
    touch: (referencePixels = 34, minimum = 44) => Math.max(value(referencePixels), minimum),
  };
}

import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';

import { createResidentDesignScale } from '@/lib/residentDesignScale';

export function useResidentDesignScale() {
  const { width } = useWindowDimensions();
  return useMemo(() => createResidentDesignScale(width), [width]);
}

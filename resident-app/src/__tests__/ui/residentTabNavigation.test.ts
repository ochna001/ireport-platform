import {
  VISIBLE_RESIDENT_TAB_ROUTES,
  isVisibleResidentTabRoute,
  resolveResidentTabFocusRoute,
} from '../../../lib/residentTabNavigation';

describe('resident tab navigation', () => {
  it('exposes exactly the three resident primary tabs', () => {
    expect(VISIBLE_RESIDENT_TAB_ROUTES).toEqual(['index', 'reports', 'profile']);
    expect(VISIBLE_RESIDENT_TAB_ROUTES).toHaveLength(3);
    expect(isVisibleResidentTabRoute('chat-report')).toBe(false);
  });

  it('keeps guided intake under the Report navigation context', () => {
    expect(resolveResidentTabFocusRoute('chat-report')).toBe('index');
    expect(resolveResidentTabFocusRoute('reports')).toBe('reports');
    expect(resolveResidentTabFocusRoute('profile')).toBe('profile');
  });

  it('falls back safely to Report for unresolved or nonresident routes', () => {
    expect(resolveResidentTabFocusRoute(undefined)).toBe('index');
    expect(resolveResidentTabFocusRoute('unknown')).toBe('index');
  });
});

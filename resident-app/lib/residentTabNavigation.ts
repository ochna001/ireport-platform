export const VISIBLE_RESIDENT_TAB_ROUTES = ['index', 'reports', 'profile'] as const;

export type VisibleResidentTabRoute = (typeof VISIBLE_RESIDENT_TAB_ROUTES)[number];

export function isVisibleResidentTabRoute(routeName: string): routeName is VisibleResidentTabRoute {
  return (VISIBLE_RESIDENT_TAB_ROUTES as readonly string[]).includes(routeName);
}

export function resolveResidentTabFocusRoute(routeName: string | undefined): VisibleResidentTabRoute {
  if (routeName === 'chat-report') return 'index';
  if (routeName && isVisibleResidentTabRoute(routeName)) return routeName;
  return 'index';
}

import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { getSessionScope } from '../utils/sessionScope';

export default function MainDispatcherOnly({ children }: { children: ReactNode }) {
  return getSessionScope().role === 'Admin' ? <>{children}</> : <Navigate to="/dashboard" replace />;
}

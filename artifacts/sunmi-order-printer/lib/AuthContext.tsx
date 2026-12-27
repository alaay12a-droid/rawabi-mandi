import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, api, setUnauthorizedHandler } from './api';
import type { DashboardUser } from './types';
import { stopAlert } from './sound';
import { restoreSession } from './session';
import { clearCachedProfile, loadCachedProfile, saveCachedProfile } from './session-store';
import { AppState } from 'react-native';

interface AuthValue {
  user: DashboardUser | null;
  loading: boolean;
  error: string | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: (silent?: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
  const [user, setUser] = useState<DashboardUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const expire = useCallback(() => {
    setUser(null);
    client.clear();
    void stopAlert();
    void clearCachedProfile();   // session ended (401 / logout): forget the cached profile
  }, [client]);

  // Restores the saved session. The server decides: 401 ends it; an unreachable
  // server (boot before Wi-Fi, outage) never logs the user out. `silent` retries
  // do not flash the loading screen over the login form.
  const [retryOffline, setRetryOffline] = useState(0);
  const refreshSession = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const result = await restoreSession<DashboardUser>({
        me: api.me, loadCached: loadCachedProfile, saveCached: saveCachedProfile, clearCached: clearCachedProfile,
        isUnauthorized: cause => cause instanceof ApiError && cause.status === 401,
      });
      if (result.status === 'ok') { setUser(result.user); return; }
      if (result.status === 'offline') {
        if (result.user) setUser(result.user);   // keep the terminal open; revalidated every minute
        else setError('تعذر الاتصال بالخادم للتحقق من الجلسة؛ تتم إعادة المحاولة تلقائيًا');
        setRetryOffline(n => n + 1);
        return;
      }
      expire();
      if (result.status === 'expired' && result.hadCache) setError('انتهت صلاحية الجلسة. سجّل الدخول مرة أخرى.');
    } catch (cause) {
      expire();
      setError(cause instanceof Error ? cause.message : 'تعذر التحقق من الجلسة');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [expire]);

  // No cached profile and the server was unreachable: keep trying quietly.
  useEffect(() => {
    if (user || retryOffline === 0) return;
    const timer = setTimeout(() => { void refreshSession(true); }, 8000);
    return () => clearTimeout(timer);
  }, [user, retryOffline, refreshSession]);

  useEffect(() => {
    setUnauthorizedHandler(expire);
    void refreshSession();
    return () => setUnauthorizedHandler(null);
  }, [expire, refreshSession]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    const revalidate = async () => {
      try {
        const actor = await api.me();
        if (active) {
          setUser(actor);
          setError(null);
          void saveCachedProfile(actor).catch(() => {});
        }
      } catch (cause) {
        if (!active) return;
        if (cause instanceof ApiError && cause.status === 401) expire();
        else setError(cause instanceof Error ? cause.message : 'تعذر تجديد الجلسة');
      }
    };
    void revalidate();   // verify a cached profile with the server right away
    const interval = setInterval(() => { void revalidate(); }, 60000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void revalidate();
    });
    return () => { active = false; clearInterval(interval); subscription.remove(); };
  }, [user?.id, expire]);

  const login = async (username: string, password: string) => {
    if (!username.trim() || !password) throw new Error('أدخل اسم المستخدم وكلمة المرور');
    setError(null);
    try {
      const actor = await api.login(username.trim(), password);
      // Do not copy the password or httpOnly cookie into AsyncStorage.
      client.clear();
      setUser(actor);
      void saveCachedProfile(actor).catch(() => {});
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'تعذر تسجيل الدخول';
      setError(message);
      throw new Error(message);
    }
  };

  const logout = async () => {
    // A failed logout must not falsely claim to have revoked the server cookie.
    await api.logout();
    await clearCachedProfile();
    expire();
  };

  return <AuthContext.Provider value={{ user, loading, error, login, logout, refreshSession }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider غير متاح');
  return value;
}

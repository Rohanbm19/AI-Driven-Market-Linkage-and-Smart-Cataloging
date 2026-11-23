import { createContext, useContext, useEffect, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient.js';

const AuthContext = createContext(null);
const anonymousAccount = { role: null, isAuthenticated: false };

async function getAccount(session) {
  const user = session?.user;
  if (!user) return anonymousAccount;

  let profile = null;
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('role, full_name, studio_name, requested_role')
      .eq('id', user.id)
      .maybeSingle();

    if (!error && data) {
      profile = data;
    }
  } catch (err) {
    console.warn('Direct profile query notice:', err.message);
  }

  // If profile is missing (e.g. database trigger didn't fire), self-heal via backend sync
  if (!profile && session?.access_token) {
    try {
      const configuredApiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').trim().replace(/\/+$/, '');
      const baseApi = /\/api$/i.test(configuredApiUrl) ? configuredApiUrl : `${configuredApiUrl}/api`;
      const res = await fetch(`${baseApi}/artisans/sync-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`
        }
      });
      if (res.ok) {
        const json = await res.json();
        if (json.profile) {
          profile = json.profile;
        }
      }
    } catch (syncErr) {
      console.warn('Profile sync fallback notice:', syncErr.message);
    }
  }

  const metaRole = user.user_metadata?.role || (user.user_metadata?.requested_role === 'artisan' ? 'artisan' : 'buyer');
  const resolvedRole = profile?.role || metaRole;
  const resolvedRequestedRole = profile?.requested_role || user.user_metadata?.requested_role || 'buyer';

  return {
    id: user.id,
    email: user.email || null,
    fullName: profile?.full_name || user.user_metadata?.full_name || null,
    studioName: profile?.studio_name || user.user_metadata?.studio_name || null,
    requestedRole: resolvedRequestedRole,
    phone: user.phone || user.user_metadata?.phone || null,
    createdAt: user.created_at || null,
    role: resolvedRole,
    isAuthenticated: true
  };
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(anonymousAccount);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem('kalasetu_user');
    }

    if (!isSupabaseConfigured()) {
      setIsLoading(false);
      return undefined;
    }

    let active = true;
    let requestVersion = 0;

    const syncSession = async (nextSession) => {
      const version = ++requestVersion;
      const account = await getAccount(nextSession);
      if (!active || version !== requestVersion) return account;
      setSession(account);
      setAuthError('');
      setIsLoading(false);
      return account;
    };

    const handleAuthError = (error, nextSession = null) => {
      console.error('Unable to load the authenticated account:', error);
      if (!active) return;
      setSession(nextSession?.user
        ? {
            id: nextSession.user.id,
            email: nextSession.user.email || null,
            fullName: nextSession.user.user_metadata?.full_name || null,
            studioName: nextSession.user.user_metadata?.studio_name || null,
            requestedRole: nextSession.user.user_metadata?.requested_role || 'buyer',
            phone: nextSession.user.phone || null,
            createdAt: nextSession.user.created_at || null,
            role: null,
            isAuthenticated: true
          }
        : anonymousAccount);
      setAuthError(error.message || 'Unable to verify your KalaSetu account role. Please try again.');
      setIsLoading(false);
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setTimeout(() => {
        syncSession(nextSession).catch((error) => handleAuthError(error, nextSession));
      }, 0);
    });

    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (error) {
          handleAuthError(error);
          return;
        }
        syncSession(data.session).catch((syncError) => handleAuthError(syncError, data.session));
      })
      .catch((error) => handleAuthError(error));

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const refreshAuth = async (supabaseSession = null) => {
    let nextSession = supabaseSession;
    if (!nextSession) {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      nextSession = data.session;
    }

    const account = await getAccount(nextSession);
    setSession(account);
    setAuthError('');
    setIsLoading(false);
    return account;
  };

  const signOut = async () => {
    if (isSupabaseConfigured()) {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    }
    setSession(anonymousAccount);
    setAuthError('');
  };

  const value = {
    ...session,
    isAuthenticated: Boolean(session?.isAuthenticated),
    isArtisan: session?.role === 'artisan',
    role: session?.role ?? null,
    isLoading,
    authError,
    refreshAuth,
    signOut
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

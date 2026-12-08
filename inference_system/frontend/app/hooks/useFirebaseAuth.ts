// ============================================================
// hooks/useFirebaseAuth.ts
// Firebase 匿名認証 & ID トークン取得・リフレッシュ管理 Hook
// ============================================================

"use client";

import { useCallback, useEffect, useState } from "react";
import { signInAnonymously, type User } from "firebase/auth";
import { getFirebaseAuth, isFirebaseConfigured } from "../lib/firebase";

export type AuthStatus =
  | "initializing"
  | "authenticated"
  | "unconfigured"
  | "error";

export interface UseFirebaseAuthResult {
  user: User | null;
  uid: string | null;
  authStatus: AuthStatus;
  authError: string | null;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

export function useFirebaseAuth(): UseFirebaseAuthResult {
  const configured = isFirebaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>(
    configured ? "initializing" : "unconfigured"
  );
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!configured) {
      return;
    }

    const auth = getFirebaseAuth();
    if (!auth) {
      return;
    }

    let cancelled = false;
    signInAnonymously(auth)
      .then((cred) => {
        if (cancelled) return;
        setUser(cred.user);
        setAuthStatus("authenticated");
        setAuthError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error("[FirebaseAuth] 匿名認証エラー:", err);
        setAuthStatus("error");
        setAuthError("Firebase 匿名認証に失敗しました");
      });

    return () => {
      cancelled = true;
    };
  }, [configured]);

  const getIdToken = useCallback(
    async (forceRefresh = false): Promise<string> => {
      if (!configured) {
        return "";
      }
      if (user) {
        return await user.getIdToken(forceRefresh);
      }
      const auth = getFirebaseAuth();
      if (!auth) {
        throw new Error("Firebase Auth が初期化されていません。");
      }
      const cred = await signInAnonymously(auth);
      setUser(cred.user);
      setAuthStatus("authenticated");
      return await cred.user.getIdToken(forceRefresh);
    },
    [configured, user]
  );

  return {
    user,
    uid: user?.uid ?? null,
    authStatus,
    authError,
    getIdToken,
  };
}

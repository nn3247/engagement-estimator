// ============================================================
// lib/firebase.ts
// Firebase 匿名認証クライアント初期化（データはアップロードしない）
// ============================================================

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.authDomain &&
      firebaseConfig.projectId &&
      firebaseConfig.appId
  );
}

let cachedApp: FirebaseApp | null = null;

function getOrInitApp(): FirebaseApp | null {
  if (!isFirebaseConfigured()) {
    return null;
  }
  if (cachedApp) return cachedApp;
  cachedApp =
    getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
  return cachedApp;
}

export function getFirebaseAuth(): Auth | null {
  try {
    const app = getOrInitApp();
    if (!app) return null;
    return getAuth(app);
  } catch (err) {
    console.error("Firebase Auth初期化エラー:", err);
    return null;
  }
}

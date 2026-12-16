import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  setPersistence,
  signInWithPopup,
  signOut as firebaseSignOut,
  type Auth,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

function initPersistentAuth(): Auth {
  if (typeof window === 'undefined') {
    return getAuth(app);
  }
  try {
    return initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    const existing = getAuth(app);
    void setPersistence(existing, indexedDBLocalPersistence).catch(() =>
      setPersistence(existing, browserLocalPersistence).catch(() => undefined),
    );
    return existing;
  }
}

export const auth = initPersistentAuth();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function ensureAuthPersistence(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    await setPersistence(auth, indexedDBLocalPersistence);
  } catch {
    try {
      await setPersistence(auth, browserLocalPersistence);
    } catch {
      // Ignore if environment already locked persistence or running outside DOM
    }
  }
}

function isOfflineOrNetworkError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? `${(err as { code?: string }).code ?? ''} ${err.message}`
      : String(err);
  const lower = raw.toLowerCase();
  return (
    lower.includes('network-request-failed') ||
    lower.includes('client is offline') ||
    lower.includes('unavailable') ||
    lower.includes('failed to fetch') ||
    lower.includes('network')
  );
}

/**
 * Refreshes the Firebase ID token safely when online without ever calling signOut
 * on transient network disconnections or background/foreground transitions.
 */
export async function refreshCurrentUserTokenSafely(
  forceRefresh = false,
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  try {
    await currentUser.getIdToken(forceRefresh);
    return true;
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      return false;
    }
    return false;
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<{
  reachable: boolean;
  offline: boolean;
  message?: string;
}> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { reachable: true, offline: false };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (client is offline).');
      return {
        reachable: false,
        offline: true,
        message:
          'Cloud database client is offline. Verify network connectivity and Firebase configuration.',
      };
    }
    // Permission denied / not found means server IS reachable and rules are actively enforcing
    return { reachable: true, offline: false };
  }
}

if (typeof window !== 'undefined') {
  void testFirestoreConnection();
}

let activeSignInPromise: Promise<void> | null = null;

function isPopupRaceOrAssertionError(err: unknown): boolean {
  const raw = err instanceof Error ? `${(err as { code?: string }).code ?? ''} ${err.message}` : String(err);
  return (
    raw.includes('Pending promise was never set') ||
    raw.includes('INTERNAL ASSERTION FAILED') ||
    raw.includes('auth/cancelled-popup-request') ||
    raw.includes('auth/popup-closed-by-user')
  );
}

export async function signInWithGoogleJournal(): Promise<void> {
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  activeSignInPromise = (async () => {
    try {
      await ensureAuthPersistence();
      await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
    } catch (err) {
      if (isPopupRaceOrAssertionError(err)) {
        // Give Firebase Auth a brief moment to settle in case the popup completed just as the window closed
        await new Promise((resolve) => window.setTimeout(resolve, 200));
        if (auth.currentUser) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('popup-closed-by-user')) {
          throw new Error('Google sign-in popup was closed before finishing. Please try again.');
        }
        throw new Error(
          'Google sign-in popup was interrupted before completing. Please click Sign In with Google once and wait for the popup.',
        );
      }
      throw err;
    } finally {
      activeSignInPromise = null;
    }
  })();

  return activeSignInPromise;
}

export async function signOutJournal(): Promise<void> {
  await firebaseSignOut(auth);
}

export function formatFriendlyDatabaseError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('Quota exceeded') || raw.includes('resource-exhausted')) {
    return 'Firestore daily free-tier quota exceeded. Quota resets next day (midnight Pacific).';
  }
  if (raw.includes('the client is offline') || raw.includes('unavailable')) {
    return 'Cloud database is currently unreachable/offline. Analysis was NOT confirmed saved to cloud storage.';
  }
  if (raw.includes('auth/popup-blocked')) {
    return 'Browser blocked the Google sign-in popup. Please allow popups for this site and try again.';
  }
  if (
    raw.includes('Pending promise was never set') ||
    raw.includes('INTERNAL ASSERTION FAILED') ||
    raw.includes('auth/cancelled-popup-request')
  ) {
    return 'Google sign-in popup was interrupted. Please click Sign In with Google once and wait for the popup to complete.';
  }
  if (raw.includes('Missing or insufficient permissions') || raw.includes('permission-denied')) {
    return 'Cloud database permission check failed. Please sign in with a verified Google account to sync journal records.';
  }
  return raw;
}

import React, { createContext, useState, useEffect, useCallback, useMemo } from 'react';
import {
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../config/firebase';
import type { AdminUserProfile, LoginCredentials } from '../types/auth';
import { getFriendlyErrorMessage } from '../utils/firebaseErrors';
import { ensureServerClockSynced } from '../services/serverClockSyncService';

export interface AuthContextValue {
  currentUser: AdminUserProfile | null;
  firebaseUser: FirebaseUser | null;
  loading: boolean;
  error: string | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isFirebaseReady: boolean;
  login: (credentials: LoginCredentials) => Promise<void>;
  logout: () => Promise<void>;
  clearError: () => void;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<AdminUserProfile | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const isFirebaseReady = isFirebaseConfigured();

  // Helper to extract, verify, and auto-seed user profile in Firestore
  const fetchUserProfile = useCallback(async (user: FirebaseUser): Promise<AdminUserProfile> => {
    const isKnownAdmin =
      user.email === 'uh5882000@gmail.com' ||
      user.email === 'admin@sadiqbookagency.com';

    try {
      if (db) {
        const userDocRef = doc(db, 'users', user.uid);
        const userSnapshot = await getDoc(userDocRef);

        if (userSnapshot.exists()) {
          const data = userSnapshot.data();
          const profile: AdminUserProfile = {
            uid: user.uid,
            email: user.email || '',
            displayName: data.displayName || user.displayName || user.email?.split('@')[0] || (isKnownAdmin ? 'Sadiq Book Agency Admin' : 'Administrator'),
            role: data.role || (isKnownAdmin ? 'admin' : 'cashier'),
            isActive: data.isActive !== false,
            createdAt: data.createdAt || user.metadata.creationTime,
            lastLoginAt: new Date().toISOString(),
          };

          // Asynchronously refresh lastLoginAt in Firestore
          setDoc(userDocRef, { lastLoginAt: profile.lastLoginAt }, { merge: true }).catch((err) => {
            console.warn('Background user lastLoginAt update notice:', err);
          });

          return profile;
        } else {
          // Document does not exist in Firestore yet: seed it now so Firestore security rules recognize the active user
          const defaultProfile: AdminUserProfile = {
            uid: user.uid,
            email: user.email || '',
            displayName: user.displayName || user.email?.split('@')[0] || (isKnownAdmin ? 'Sadiq Book Agency Admin' : 'Staff Cashier'),
            role: isKnownAdmin ? 'admin' : 'cashier',
            isActive: true,
            createdAt: user.metadata.creationTime || new Date().toISOString(),
            lastLoginAt: new Date().toISOString(),
          };

          try {
            await setDoc(userDocRef, {
              ...defaultProfile,
              updatedAt: new Date().toISOString(),
            }, { merge: true });
          } catch (writeErr) {
            console.warn('Notice: Auto-seed profile deferred:', writeErr);
          }

          return defaultProfile;
        }
      }
    } catch (firestoreError) {
      console.warn('Firestore user profile fetch notice (using auth defaults):', firestoreError);
    }

    // Default admin profile built from Firebase Auth token
    return {
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || user.email?.split('@')[0] || (isKnownAdmin ? 'Sadiq Book Agency Admin' : 'Store Administrator'),
      role: isKnownAdmin ? 'admin' : 'cashier',
      isActive: true,
      createdAt: user.metadata.creationTime,
      lastLoginAt: user.metadata.lastSignInTime,
    };
  }, []);

  // Listen to Firebase Auth state changes
  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        setFirebaseUser(user);
        ensureServerClockSynced({ maxWaitMs: 3000 }).catch(() => {});
        const profile = await fetchUserProfile(user);
        setCurrentUser(profile);
      } else {
        setFirebaseUser(null);
        setCurrentUser(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, [fetchUserProfile]);

  const login = useCallback(
    async ({ email, password, rememberMe = true }: LoginCredentials) => {
      setError(null);
      setLoading(true);

      if (!isFirebaseConfigured()) {
        setLoading(false);
        const configErrorMsg =
          'Firebase is not yet configured with valid credentials in .env. Please add your VITE_FIREBASE_* values in your .env file.';
        setError(configErrorMsg);
        throw new Error(configErrorMsg);
      }

      if (!auth) {
        setLoading(false);
        const errorMsg = 'Firebase Authentication service is not initialized.';
        setError(errorMsg);
        throw new Error(errorMsg);
      }

      try {
        // Set persistence based on "remember me"
        await setPersistence(
          auth,
          rememberMe ? browserLocalPersistence : browserSessionPersistence
        );

        const userCredential = await signInWithEmailAndPassword(auth, email, password);
        const profile = await fetchUserProfile(userCredential.user);
        setCurrentUser(profile);
        setFirebaseUser(userCredential.user);
      } catch (err: any) {
        const readableMessage = getFriendlyErrorMessage(err?.code || err?.message || 'unknown');
        setError(readableMessage);
        throw new Error(readableMessage);
      } finally {
        setLoading(false);
      }
    },
    [fetchUserProfile]
  );

  const logout = useCallback(async () => {
    setLoading(true);
    try {
      if (auth) {
        await firebaseSignOut(auth);
      }
      setCurrentUser(null);
      setFirebaseUser(null);
      setError(null);
    } catch (err: any) {
      console.error('Logout error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo(
    () => ({
      currentUser,
      firebaseUser,
      loading,
      error,
      isAuthenticated: Boolean(currentUser),
      isAdmin: currentUser?.role === 'admin',
      isFirebaseReady,
      login,
      logout,
      clearError,
    }),
    [currentUser, firebaseUser, loading, error, isFirebaseReady, login, logout, clearError]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};


'use client';

import React, { createContext, useContext } from 'react';
import { OWNER_STUDIO_USER, StudioUser } from '@/lib/firebase';

interface FirebaseContextValue {
  user: StudioUser | null;
  authReady: boolean;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  user: OWNER_STUDIO_USER,
  authReady: true,
});

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  return (
    <FirebaseContext.Provider value={{ user: OWNER_STUDIO_USER, authReady: true }}>
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebaseAuth() {
  return useContext(FirebaseContext);
}

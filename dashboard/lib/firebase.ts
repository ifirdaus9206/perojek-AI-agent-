// Sambungan bersatu Hab Ejen FZ — LapisQC Studio menggunakan log masuk pemilik & Supabase utama (okeukdarvlcslxhcgpvo)

export interface StudioUser {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
  emailVerified: boolean;
  isAnonymous: boolean;
  tenantId: string | null;
  providerData: Array<{
    providerId: string;
    displayName: string | null;
    email: string | null;
    photoURL: string | null;
  }>;
}

export const OWNER_STUDIO_USER: StudioUser = {
  uid: 'pemilik-fzhab',
  displayName: 'Pemilik Bersama FZ',
  email: 'ifirdaus9206@gmail.com',
  photoURL: '/logo-fz.jpg',
  emailVerified: true,
  isAnonymous: false,
  tenantId: null,
  providerData: [
    {
      providerId: 'hab-ejen-owner',
      displayName: 'Pemilik Bersama FZ',
      email: 'ifirdaus9206@gmail.com',
      photoURL: '/logo-fz.jpg',
    },
  ],
};

export const db = { __provider: 'supabase-lapisqc' };
export const auth = { currentUser: OWNER_STUDIO_USER };

export async function signInWithGoogle(): Promise<StudioUser> {
  return OWNER_STUDIO_USER;
}

export async function logOut(): Promise<void> {
  if (typeof window !== 'undefined') {
    window.location.href = '/';
  }
}

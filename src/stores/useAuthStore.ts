import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface User {
  id: string;
  email: string;
  role: string;
  publicKey?: string;
}

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;

  // Actions
  setUser: (user: User | null) => void;
  setToken: (token: string | null) => void;
  login: (user: User, token: string) => void;
  logout: () => void;
  updateUser: (updates: Partial<User>) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      token: null,
      isAuthenticated: false,

      setUser: (user) =>
        set({
          user,
          isAuthenticated: !!user,
        }),

      setToken: (token) =>
        set({
          token,
        }),

      login: (user, token) =>
        set({
          user,
          token,
          isAuthenticated: true,
        }),

      logout: () =>
        set({
          user: null,
          token: null,
          isAuthenticated: false,
        }),

      updateUser: (updates) =>
        set((state) => ({
          user: state.user ? { ...state.user, ...updates } : null,
        })),
    }),
    {
      name: 'auth-storage', // unique name for localStorage key
      partialize: (state) => ({
        user: state.user,
        token: state.token,
      }), // only persist user and token
      onRehydrateStorage: () => {
        // Return a callback that runs after rehydration
        return (state, error) => {
          if (error) {
            console.error('Failed to rehydrate auth store:', error);
            return;
          }

          // Recompute isAuthenticated based on persisted user and token
          if (state && state.user && state.token) {
            state.isAuthenticated = true;
          }
        };
      },
    }
  )
);

// Selector helpers
export const getUser = () => useAuthStore.getState().user;
export const getToken = () => useAuthStore.getState().token;
export const isAuthenticated = () => useAuthStore.getState().isAuthenticated;

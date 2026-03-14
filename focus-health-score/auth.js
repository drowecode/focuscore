// auth.js — Google OAuth scaffolding for FHS social features

const FHS_AUTH = (() => {
  let currentUser = null;

  // Sign in with Google via chrome.identity
  async function signIn() {
    return new Promise((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive: true }, async (token) => {
        if (chrome.runtime.lastError || !token) {
          console.error('[FHS Auth] Sign-in failed:', chrome.runtime.lastError?.message);
          reject(chrome.runtime.lastError);
          return;
        }

        try {
          // Fetch basic profile info
          const res = await fetch(
            'https://www.googleapis.com/oauth2/v2/userinfo',
            { headers: { Authorization: `Bearer ${token}` } }
          );
          const profile = await res.json();
          currentUser = { token, ...profile };
          await chrome.storage.local.set({ fhsUser: currentUser });
          console.log('[FHS Auth] Signed in as:', currentUser.email);
          resolve(currentUser);
        } catch (err) {
          console.error('[FHS Auth] Profile fetch failed:', err);
          reject(err);
        }
      });
    });
  }

  // Sign out and clear token
  async function signOut() {
    return new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: false }, (token) => {
        if (token) {
          chrome.identity.removeCachedAuthToken({ token }, async () => {
            await chrome.storage.local.remove('fhsUser');
            currentUser = null;
            console.log('[FHS Auth] Signed out');
            resolve();
          });
        } else {
          resolve();
        }
      });
    });
  }

  // Restore session from storage on load
  async function restoreSession() {
    const data = await chrome.storage.local.get('fhsUser');
    if (data.fhsUser) {
      currentUser = data.fhsUser;
      console.log('[FHS Auth] Session restored for:', currentUser.email);
    }
    return currentUser;
  }

  function getUser() { return currentUser; }
  function isSignedIn() { return currentUser !== null; }

  return { signIn, signOut, restoreSession, getUser, isSignedIn };
})();

import { signOutOfApp } from '../firebase/modules/auth';
import { AutosaveFlushOptions } from './autosave';
import { disposeChallengeAutosaves } from './challengeAutosave';

const LOGOUT_SAVE_TIMEOUT_MS = 3000;

export function createChallengeLogout(flush: (options?: AutosaveFlushOptions) => Promise<void>, goToLogin: () => void): () => Promise<void> {
  let loggingOut = false;

  return async () => {
    if (loggingOut) return;
    loggingOut = true;

    // Give the save time to use the Firebase token, but don't let it block logout.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), LOGOUT_SAVE_TIMEOUT_MS);
      });
      const result = await Promise.race([deadline, flush()]);
      if (result === 'timeout') {
        // Start the replacement before sign-out clears the cached token.
        void flush({ keepalive: true }).catch(() => undefined);
      }
    } catch {
      // A failed save should not prevent sign-out.
    } finally {
      clearTimeout(timer);
    }

    try {
      await signOutOfApp();
      disposeChallengeAutosaves();
      goToLogin();
    } catch (error) {
      loggingOut = false;
      console.error('Failed to log out of challenge', error);
    }
  };
}

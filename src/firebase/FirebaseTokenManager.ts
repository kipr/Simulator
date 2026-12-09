import { Auth, User } from 'firebase/auth';
import TokenManager from '../db/TokenManager';

const REFRESH_MARGIN_MS = 5 * 60_000;
const REFRESH_RETRY_MS = 30_000;
const KEEPALIVE_TOKEN_MARGIN_MS = 60_000;

class FirebaseTokenManager implements TokenManager {
  private auth_: Auth;
  private observedUser_: User | null = null;
  private cachedToken_: { user: User; token: string; expiresAt: number; serverExpiresAt: number } | undefined;
  private refreshTimer_: ReturnType<typeof setTimeout> | undefined;

  constructor(auth: Auth) {
    this.auth_ = auth;
    auth.onIdTokenChanged(user => {
      if (user !== auth.currentUser) return;
      const isNewUser = user !== this.observedUser_;
      if (isNewUser) {
        this.observedUser_ = user;
        this.cachedToken_ = undefined;
        clearTimeout(this.refreshTimer_);
      }
      // The initial notification can carry a restored token, whose lifetime has already started.
      if (user) void this.refreshCache_(user, isNewUser);
    });
  }

  cachedToken(): string | undefined {
    const cached = this.cachedToken_;
    if (cached && cached.user === this.auth_.currentUser && cached.expiresAt >= Date.now() + KEEPALIVE_TOKEN_MARGIN_MS) {
      return cached.token;
    }
  }

  private async refreshCache_(user: User, forceRefresh: boolean): Promise<void> {
    try {
      const { token, expirationTime, issuedAtTime } = await user.getIdTokenResult(forceRefresh);
      if (user !== this.auth_.currentUser) return;
      const serverExpiresAt = Date.parse(expirationTime);
      if (this.cachedToken_?.user === user && this.cachedToken_.serverExpiresAt > serverExpiresAt) return;
      // Use the JWT lifetime on the local clock, as Firebase does, to tolerate clock skew.
      const expiresAt = Date.now() + (serverExpiresAt - Date.parse(issuedAtTime));
      this.cachedToken_ = { user, token, expiresAt, serverExpiresAt };
      // The public listener observes changes but doesn't keep an idle tab's token fresh.
      this.scheduleRefresh_(user, Math.max(REFRESH_RETRY_MS, expiresAt - Date.now() - REFRESH_MARGIN_MS));
    } catch {
      if (user === this.auth_.currentUser) this.scheduleRefresh_(user, REFRESH_RETRY_MS);
    }
  }

  private scheduleRefresh_(user: User, delay: number): void {
    clearTimeout(this.refreshTimer_);
    this.refreshTimer_ = setTimeout(() => {
      if (user === this.auth_.currentUser) void this.refreshCache_(user, true);
    }, delay);
  }

  async token(): Promise<string> {
    const user = this.auth_.currentUser;
    if (!user) throw new Error('No user is signed in');
    const cached = this.cachedToken_;
    // Firebase may still reuse a token that is too close to expiry for keepalive.
    const forceRefresh = cached?.user === user && cached.expiresAt < Date.now() + KEEPALIVE_TOKEN_MARGIN_MS;
    const token = await user.getIdToken(forceRefresh);
    return token;
  }

  auth(): Auth {
    return this.auth_;
  }
}

export default FirebaseTokenManager;
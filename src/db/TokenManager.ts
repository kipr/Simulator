import { Auth } from "firebase/auth";

interface TokenManager {
  token(): Promise<string>;
  /** Returns a usable token for the current user without starting a refresh. */
  cachedToken(): string | undefined;
  auth(): Auth | null;
}

export default TokenManager;
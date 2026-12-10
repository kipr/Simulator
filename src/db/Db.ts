import Dict from '../util/objectOps/Dict';
import Error from './Error';
import Selector from './Selector';
import TokenManager from './TokenManager';

/** Browsers cap the combined size of in-flight keepalive request bodies at 64 KiB. */
export const KEEPALIVE_MAX_BYTES = 64 * 1024;

interface Request {
  url: string;
  expectedStatus: number;
  method?: string;
  body?: string;
  keepalive?: boolean;
  signal?: AbortSignal;
}

export interface SetOptions {
  /**
   * Ask the browser to finish the request even if the page is closing.
   * Falls back to a normal fetch when the body would exceed the shared keepalive budget.
   */
  keepalive?: boolean;
  signal?: AbortSignal;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

interface OutstandingPromise<T = unknown> {
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

interface PendingRequest {
  request: Request;
  outstandingPromise: OutstandingPromise;
}

class Db {
  private static keepaliveBytesInFlight_ = 0;

  private uri_: string;
  private tokenManager_: TokenManager;

  private pendingRequests_: PendingRequest[] = [];

  get tokenManager() { return this.tokenManager_; }
  set tokenManager(tokenManager: TokenManager) {
    const firePending = this.tokenManager_ === undefined && tokenManager !== undefined;
    this.tokenManager_ = tokenManager;
    if (firePending) this.firePending_();
  }

  private firePending_() {
    for (const pendingRequest of this.pendingRequests_) {
      this.request_(pendingRequest.request)
        .then(res => {
          pendingRequest.outstandingPromise.resolve(res);
        })
        .catch(err => {
          pendingRequest.outstandingPromise.reject(err);
        });
    }
  }

  constructor(uri: string, tokenManager?: TokenManager) {
    this.uri_ = uri;
    this.tokenManager_ = tokenManager;
  }


  private static async parseError_(res: Response): Promise<Error> {
    const text = await res.text();
    let message: string;

    if (text && text.length > 0) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        message = JSON.parse(text).message;
      } catch (e) {
        message = text;
      }
    } else {
      message = res.statusText;
    }

    return {
      type: 'db-error',
      code: res.status,
      message,
    };
  }

  private async request_(request: Request) {
    // Start keepalive fetches in the page-hide handler when auth is already available.
    const cachedToken = request.keepalive ? this.tokenManager_?.cachedToken() : undefined;
    const token = cachedToken ?? await this.tokenManager_?.token();
    const bodyBytes = request.keepalive && request.body !== undefined ? utf8ByteLength(request.body) : 0;
    const keepalive = request.keepalive && Db.fitsKeepalive_(bodyBytes);
    return this.fetch_(request, token, keepalive, keepalive ? bodyBytes : 0);
  }

  private static fitsKeepalive_(bodyBytes: number): boolean {
    return Db.keepaliveBytesInFlight_ + bodyBytes <= KEEPALIVE_MAX_BYTES;
  }

  private async fetch_(request: Request, token: string | undefined, keepalive: boolean, reservedBytes: number): Promise<Response> {
    const { signal } = request;
    if (signal?.aborted) throw signal.reason;
    const headers = new Headers();
    headers.append('Content-Type', 'application/json');
    if (token !== undefined) headers.append('Authorization', `Bearer ${token}`);
    Db.keepaliveBytesInFlight_ += reservedBytes;
    try {
      const res = await fetch(request.url, {
        headers,
        method: request.method,
        body: request.body,
        keepalive: keepalive ? true : undefined,
        signal,
      });
      if (res.status !== request.expectedStatus) throw await Db.parseError_(res);
      return res;
    } finally {
      // Chromium can still count these bytes after fetch settles, until a later task.
      if (reservedBytes > 0) {
        setTimeout(() => { Db.keepaliveBytesInFlight_ -= reservedBytes; }, 0);
      }
    }
  }

  private static outstandingPromise_<T = unknown>(): [Promise<T>, OutstandingPromise<T>] {
    const ret: OutstandingPromise<T> = {
      resolve: null,
      reject: null,
    };
    const promise = new Promise<T>((res, rej) => {
      ret.resolve = res;
      ret.reject = rej;
    });

    return [promise, ret];
  }

  private setRequest_<T>({ collection, id }: Selector, value: T, partialUpdate?: boolean, options?: SetOptions): Request {
    return {
      url: `${this.uri_}/${collection}/${id}`,
      expectedStatus: 204,
      method: partialUpdate ? 'PATCH' : 'POST',
      body: JSON.stringify(value),
      keepalive: options?.keepalive,
      signal: options?.signal,
    };
  }

  /** Starts a keepalive write now, or returns undefined without sending anything. */
  trySetKeepalive<T>(selector: Selector, value: T, signal?: AbortSignal): Promise<void> | undefined {
    const token = this.tokenManager_?.cachedToken();
    if (token === undefined) return;
    const request = this.setRequest_(selector, value, false, { keepalive: true, signal });
    const bodyBytes = request.body === undefined ? 0 : utf8ByteLength(request.body);
    if (!Db.fitsKeepalive_(bodyBytes)) return;
    return this.fetch_(request, token, true, bodyBytes).then<void>(() => undefined);
  }

  async set<T>(selector: Selector, value: T, partialUpdate?: boolean, options?: SetOptions): Promise<void> {
    const request = this.setRequest_(selector, value, partialUpdate, options);
    let promise: Promise<Response>;
    if (!this.tokenManager_) {
      const [outPromise, outstandingPromise] = Db.outstandingPromise_<Response>();
      this.pendingRequests_.push({ request, outstandingPromise });
      promise = outPromise;
    } else {
      promise = this.request_(request);
    }

    await promise;
  }

  async delete({ collection, id }: Selector): Promise<void> {
    const request: Request = {
      url: `${this.uri_}/${collection}/${id}`,
      expectedStatus: 204,
      method: 'DELETE',
      keepalive: true,
    };

    let promise: Promise<Response>;

    if (!this.tokenManager_) {
      const [outPromise, outstandingPromise] = Db.outstandingPromise_<Response>();
      this.pendingRequests_.push({ request, outstandingPromise });
      promise = outPromise;
    } else {
      promise = this.request_(request);
    }

    await promise;
  }

  async get<T>({ collection, id }: Selector): Promise<T> {
    const request: Request = {
      url: `${this.uri_}/${collection}/${id}`,
      expectedStatus: 200,
    };

    let promise: Promise<Response>;
    if (!this.tokenManager_) {
      const [outPromise, outstandingPromise] = Db.outstandingPromise_<Response>();
      this.pendingRequests_.push({ request, outstandingPromise });
      promise = outPromise;
    } else {
      promise = this.request_(request);
    }

    const res = await promise;
    return await res.json() as T;
  }

  async list<T>(collection: string): Promise<Dict<T>> {
    const request: Request = {
      url: `${this.uri_}/${collection}`,
      expectedStatus: 200,
    };

    let promise: Promise<Response>;
    if (!this.tokenManager_) {
      const [outPromise, outstandingPromise] = Db.outstandingPromise_<Response>();
      this.pendingRequests_.push({ request, outstandingPromise });
      promise = outPromise;
    } else {
      promise = this.request_(request);
    }

    const res = await promise;
    return await res.json() as Dict<T>;
  }
}


export default Db;
import { Store, type SessionData } from "express-session";
import type { Redis } from "ioredis";

export interface IORedisStoreOptions {
  /**
   * io redis client instance
   */
  client: Redis;
  /**
   * Key prefix for sessions stored in Redis.
   * @default "sess:"
   */
  prefix?: string;
  /**
   * Session TTL (time to live) in seconds
   * @default 86400 (24 hours)
   */
  ttl?: number | ((sess: SessionData) => number);
  /**
   * Disable the touch method to prevent session TTL from being reset on every request
   * @default false
   */
  disable_touch?: boolean;
  /**
   * Number of keys to return per SCAN iteration when fetching all sessions
   * @default 100
   */
  scan_count?: number;
  /**
   * Disables expiration entirely (sessions will be stored without TTL)
   * @default false
   */
  disable_ttl?: boolean;
  /**
   * Custom serializer for session data
   * @default JSON
   */
  serializer?: {
    stringify: (value: SessionData) => string;
    parse: (value: string) => SessionData;
  };
}

export class IORedisStore extends Store {
  client: Redis;
  prefix: string;
  ttl: number | ((sess: SessionData) => number);
  disable_touch: boolean;
  scan_count: number;
  disable_ttl: boolean;
  serializer: {
    stringify: (value: SessionData) => string;
    parse: (value: string) => SessionData;
  };

  constructor(options: IORedisStoreOptions) {
    super();

    this.client = options.client;
    this.prefix = options.prefix ?? "sess:";
    this.serializer = options.serializer ?? JSON;
    this.ttl = options.ttl ?? 86400;
    this.disable_touch = options.disable_touch ?? false;
    this.scan_count = options.scan_count ?? 100;
    this.disable_ttl = options.disable_ttl ?? false;
  }

  get(
    sid: string,
    callback: (err: any, session?: SessionData | null) => void
  ): void {
    (async () => {
      try {
        const key = this.#key(sid);

        const data = await this.client.get(key);

        if (!data) return callback(null, null);

        const session = this.serializer.parse(data);

        return callback(null, session);
      } catch (error) {
        return callback(error, null);
      }
    })();
  }

  set(sid: string, session: SessionData, callback?: (err?: any) => void): void {
    (async () => {
      try {
        const ttl = this.#ttl(session);

        if (ttl <= 0) return this.destroy(sid, callback);

        const key = this.#key(sid);
        const value = this.serializer.stringify(session);

        if (this.disable_ttl) await this.client.set(key, value);
        else await this.client.set(key, value, "EX", ttl);

        return callback?.(null);
      } catch (error) {
        callback?.(error);
      }
    })();
  }

  destroy(sid: string, callback?: (error?: any) => void): void {
    (async () => {
      try {
        await this.client.del(this.#key(sid));

        return callback?.(null);
      } catch (error) {
        callback?.(error);
      }
    })();
  }

  override touch(
    sid: string,
    session: SessionData,
    callback?: (error?: any) => void
  ): void {
    if (this.disable_touch || this.disable_ttl) return callback?.();

    (async () => {
      try {
        await this.client.expire(this.#key(sid), this.#ttl(session));

        callback?.();
      } catch (error) {
        callback?.(error);
      }
    })();
  }

  override all(
    callback: (
      err: any,
      obj?: SessionData[] | { [sid: string]: SessionData } | null
    ) => void
  ): void {
    (async () => {
      try {
        const keys = await this.#all_keys();

        if (!keys.length) return callback(null, []);

        const values = await this.client.mget(...keys);

        const sessions = values.reduce(
          (accumulator, current, index) => {
            if (!current) return accumulator;

            const session = this.serializer.parse(current) as Record<
              string,
              any
            >;

            session.id = keys[index]!.slice(this.prefix.length);
            accumulator.push(session);

            return accumulator;
          },
          [] as Record<string, any>[]
        ) as SessionData[];

        callback(null, sessions);
      } catch (error) {
        callback(error);
      }
    })();
  }

  override clear(callback?: (err?: any) => void): void {
    (async () => {
      try {
        const keys = await this.#all_keys();

        if (keys.length) await this.client.del(...keys);

        callback?.();
      } catch (error) {
        callback?.(error);
      }
    })();
  }

  override length(callback: (err: any, length?: number) => void): void {
    (async () => {
      try {
        const keys = await this.#all_keys();

        callback(null, keys.length);
      } catch (error) {
        callback(error);
      }
    })();
  }

  async ids(): Promise<string[]> {
    const keys = await this.#all_keys();

    return keys.map((key) => key.slice(this.prefix.length));
  }

  async #all_keys(): Promise<string[]> {
    return new Promise<string[]>((resolve, reject) => {
      const seen = new Set<string>();
      const stream = this.client.scanStream({
        match: `${this.prefix}*`,
        count: this.scan_count
      });

      stream.on("data", (keys: string[]) => {
        for (const key of keys) seen.add(key);
      });

      stream.on("end", () => {
        resolve(Array.from(seen));
      });

      stream.on("error", (error) => {
        reject(error);
      });
    });
  }

  #ttl(session: SessionData): number {
    if (typeof this.ttl === "function") return this.ttl(session);

    if (session.cookie?.expires) {
      const expires = new Date(session.cookie.expires).getTime();

      return Math.ceil((expires - Date.now()) / 1000);
    }

    return this.ttl;
  }

  #key(sid: string): string {
    return this.prefix + sid;
  }
}

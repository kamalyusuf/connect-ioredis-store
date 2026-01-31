import { Cookie } from "express-session";
import { Redis } from "ioredis";
import { expect, test, beforeAll, afterAll } from "vitest";
import { IORedisStore } from "./src/index.js";

let client: Redis;

beforeAll(async () => {
  client = new Redis();

  await new Promise<void>((resolve) => {
    if (client.status === "ready") resolve();
    else client.once("ready", () => resolve());
  });
});

afterAll(async () => {
  await client.quit();
});

test("defaults", () => {
  const store = new IORedisStore({ client });

  expect(store.client).toBeDefined();
  expect(store.prefix).toBe("sess:");
  expect(store.ttl).toBe(86400); // defaults to one day
  expect(store.scan_count).toBe(100);
  expect(store.serializer).toBe(JSON);
  expect(store.disable_touch).toBe(false);
  expect(store.disable_ttl).toBe(false);
});

test("redis lifecycle", async () => {
  const store = new IORedisStore({ client });
  await lifecycle(store, client);
});

async function lifecycle(store: IORedisStore, client: Redis): Promise<void> {
  // Clear all sessions
  await new Promise<void>((resolve, reject) => {
    store.clear((err) => (err ? reject(err) : resolve()));
  });

  // Set a session
  let sess = { foo: "bar", cookie: { originalMaxAge: null } };
  await new Promise<void>((resolve, reject) => {
    store.set("123", sess as any, (err) => (err ? reject(err) : resolve()));
  });

  // Get the session back
  let res = await new Promise<any>((resolve, reject) => {
    store.get("123", (err, data) => (err ? reject(err) : resolve(data)));
  });
  expect(res).toEqual(sess);

  // Check TTL is set to default
  let ttl = await client.ttl("sess:123");
  expect(ttl).toBeGreaterThanOrEqual(86399);

  // Set session with custom expiration
  ttl = 60;
  let expires = new Date(Date.now() + ttl * 1000);
  await new Promise<void>((resolve, reject) => {
    store.set(
      "456",
      { cookie: { originalMaxAge: null, expires } } as any,
      (err) => (err ? reject(err) : resolve())
    );
  });
  ttl = await client.ttl("sess:456");
  expect(ttl).toBeLessThanOrEqual(60);

  // Touch to extend TTL
  ttl = 90;
  let expires2 = new Date(Date.now() + ttl * 1000);
  await new Promise<void>((resolve, reject) => {
    store.touch(
      "456",
      { cookie: { originalMaxAge: null, expires: expires2 } } as any,
      (err) => (err ? reject(err) : resolve())
    );
  });
  ttl = await client.ttl("sess:456");
  expect(ttl).toBeGreaterThan(60);

  // Check length
  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });
  expect(res).toBe(2); // stored two keys

  // Check IDs
  res = await store.ids();
  res.sort();
  expect(res).toEqual(["123", "456"]);

  // Check all sessions
  res = await new Promise<any[]>((resolve, reject) => {
    store.all((err, data) => (err ? reject(err) : resolve(data as any[])));
  });
  res.sort((a: any, b: any) => (a.id > b.id ? 1 : -1));
  expect(res).toEqual([
    { id: "123", foo: "bar", cookie: { originalMaxAge: null } },
    {
      id: "456",
      cookie: { originalMaxAge: null, expires: expires.toISOString() }
    }
  ]);

  // Destroy a session
  await new Promise<void>((resolve, reject) => {
    store.destroy("456", (err) => (err ? reject(err) : resolve()));
  });
  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });
  expect(res).toBe(1); // one key remains

  // Clear all
  await new Promise<void>((resolve, reject) => {
    store.clear((err) => (err ? reject(err) : resolve()));
  });

  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });
  expect(res).toBe(0); // no keys remain

  // Load test with many sessions
  let count = 1000;
  await load(store, count);

  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });
  expect(res).toBe(count);

  // Clear again
  await new Promise<void>((resolve, reject) => {
    store.clear((err) => (err ? reject(err) : resolve()));
  });
  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });
  expect(res).toBe(0);

  // Test future expiration
  expires = new Date(Date.now() + 1000 * 60); // expires in the future
  await new Promise<void>((resolve, reject) => {
    store.set(
      "789",
      { cookie: { originalMaxAge: null, expires } } as any,
      (err) => (err ? reject(err) : resolve())
    );
  });

  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });
  expect(res).toBe(1);

  // Test past expiration (should destroy)
  expires = new Date(Date.now() - 1000 * 60); // expires in the past
  await new Promise<void>((resolve, reject) => {
    store.set(
      "789",
      { cookie: { originalMaxAge: null, expires } } as any,
      (err) => (err ? reject(err) : resolve())
    );
  });

  res = await new Promise<number>((resolve, reject) => {
    store.length((err, length) => (err ? reject(err) : resolve(length!)));
  });

  expect(res).toBe(0); // no key remains and that includes session 789
}

async function load(store: IORedisStore, count: number) {
  const cookie = new Cookie();
  for (let sid = 0; sid < count; sid++) {
    cookie.expires = new Date(Date.now() + 1000);
    await new Promise<void>((resolve, reject) => {
      store.set("s" + sid, { cookie } as any, (err) =>
        err ? reject(err) : resolve()
      );
    });
  }
}

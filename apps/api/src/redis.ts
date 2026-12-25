import type { Redis } from "ioredis";

/** Slot hold/release abstraction for concurrency control. */
export interface SlotHolder {
  hold(key: string, ttlSeconds: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

/** In-memory SlotHolder for tests and single-process deployments. */
export class MemorySlotHolder implements SlotHolder {
  private readonly held = new Set<string>();

  async hold(key: string, _ttlSeconds: number): Promise<boolean> {
    if (this.held.has(key)) return false;
    this.held.add(key);
    return true;
  }

  async release(key: string): Promise<void> {
    this.held.delete(key);
  }
}

/** Redis-backed SlotHolder using SET NX EX for distributed concurrency control. */
export class RedisSlotHolder implements SlotHolder {
  constructor(private readonly redis: Redis) {}

  async hold(key: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.redis.set(key, "1", "EX", ttlSeconds, "NX");
    return result === "OK";
  }

  async release(key: string): Promise<void> {
    await this.redis.del(key);
  }
}

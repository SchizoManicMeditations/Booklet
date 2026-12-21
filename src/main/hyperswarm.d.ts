declare module 'hyperswarm' {
  import type { Duplex } from 'node:stream'
  import { EventEmitter } from 'node:events'
  interface Discovery {
    flushed(): Promise<void>
    refresh(opts?: { client?: boolean; server?: boolean }): Promise<void>
    destroy(): Promise<void>
  }
  export default class Hyperswarm extends EventEmitter {
    constructor(opts?: Record<string, unknown>)
    join(topic: Buffer, opts?: { server?: boolean; client?: boolean }): Discovery
    leave(topic: Buffer): Promise<void>
    flush(): Promise<void>
    destroy(): Promise<void>
    on(ev: 'connection', fn: (sock: Duplex, info: unknown) => void): this
  }
}

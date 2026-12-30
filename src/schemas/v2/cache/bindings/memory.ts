import type {
    CacheStoreBinding,
    CacheStoreBindingListOptions,
} from './types'

import type { IfAsync } from '../internals/promise'

type MapLikeInterface<K, V> = Pick<Map<K, V>,
    | 'clear'
    | 'delete'
    | 'entries'
    | 'get'
    | 'keys'
    | 'set'
>

// TODO: make binding with a weak map and Symbol.for?
// Only exposed for testing the binding
export class DefaultBinding<IsAsync extends boolean, Value> implements CacheStoreBinding<IsAsync, Value> {
    protected cache: MapLikeInterface<string, { value: Value, metadata: object | undefined }> = new Map()
    public listLimit: number | undefined = undefined

    public constructor (
        public isAsync: IsAsync,
    ) {}

    public get (key: string) {
        return this.cache.get(key)?.value as IfAsync<IsAsync, Value | undefined>
    }

    public delete (key: string) {
        this.cache.delete(key)

        return void 0 as IfAsync<IsAsync, void>
    }

    public put (key: string, value: Value, options?: { metadata?: object }) {
        this.cache.set(key, { value, metadata: options?.metadata })

        return void 0 as IfAsync<IsAsync, void>
    }
}

export default class<IsAsync extends boolean, Value, ListOptions extends CacheStoreBindingListOptions> extends DefaultBinding<IsAsync, Value> implements Required<CacheStoreBinding<IsAsync, Value, ListOptions>> {
    public deleteAll(): IfAsync<IsAsync, void> {
        return this.cache.clear() as IfAsync<IsAsync, void>
    }

    public entries () {
        return this.cache.entries() as IfAsync<IsAsync, IteratorObject<[string, {
            value: Value;
            metadata: object | undefined;
        }]>>
    }

    public getWithMetadata (key: string) {
        const value = this.cache.get(key)
        return (value ?? undefined) as IfAsync<IsAsync, { value: Value, metadata: object | undefined } | undefined>
    }

    public list (options?: ListOptions): IfAsync<IsAsync, { keys: { key: string; metadata: object | undefined }[] }> {
        // Converted to array, as iterator functions are only added in Node.js v22
        const iterator = [...this.cache.entries()]
        const keys = typeof options?.prefix === 'string'
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            ? iterator.filter(([key]) => key.startsWith(options.prefix!))
            : iterator

        return {
            keys: keys.slice(
                options?.cursor ? Math.max(0, keys.findIndex(([key]) => key === options.cursor)) : 0,
                this.listLimit
                    ? Math.max(1, Math.min(options?.limit ?? this.listLimit, this.listLimit))
                    : options?.limit ? Math.max(1, options.limit) : undefined,
            ).map(([key, { metadata }]) => ({
                key,
                metadata,
            }))
        } as IfAsync<IsAsync, { keys: { key: string; metadata: object | undefined }[] }>
    }

    public bulkDelete(keys: string[]): IfAsync<IsAsync, void> {
        for (const key of keys) {
            this.cache.delete(key)
        }

        return void 0 as IfAsync<IsAsync, void>
    }

    public bulkGet(keys: string[]): IfAsync<IsAsync, ({ key: string, value: Value, metadata: object | undefined } | undefined)[]> {
        return keys.map(key => {
            const value = this.cache.get(key)
            if (!value) return undefined

            return {
                value: value.value,
                key,
                metadata: value.metadata,
            }
        }) as IfAsync<IsAsync, ({ key: string, value: Value, metadata: object | undefined } | undefined)[]>
    }

    public bulkPut(items: { key: string; value: Value, options?: { metadata?: object } }[]): IfAsync<IsAsync, void> {
        for (const { key, value, options } of items) {
            this.cache.set(key, { value, metadata: options?.metadata })
        }

        return void 0 as IfAsync<IsAsync, void>
    }
}

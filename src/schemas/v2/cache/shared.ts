import type { CacheStoreBinding, CacheStoreConvertOptions } from './internals/relationships'
import { type IfAsync, PromiseManager } from './internals/promise'

import { CacheStoreBindingMemory } from './bindings/'
import type { CacheStoreBindingListOptions } from './bindings/types'

import type { If, ObjValueTuple } from '../../../utils/fields'

// eslint-disable-next-line jsdoc/require-jsdoc
function getKeyLength <C extends Record<string, unknown>>(
    options: Required<CacheStoreSharedOptions<C>>
): number {
    return Object.keys(options.convert.fromKey('key')).length
}

// eslint-disable-next-line jsdoc/require-jsdoc
function parseTupleKey <T extends unknown[], Value, Options>(args: [...T, Value, Options | undefined], keyLength: number) {
    const keys = args.slice(0, keyLength) as T
    const value = args.at(keyLength) as Value | undefined, options = args.at(keyLength + 1) as Options | undefined

    if (value === undefined) throw new Error()
    return { keys, value, options }
}

export interface CacheStoreSharedOptions<
    C extends Record<string, unknown> = Record<string, unknown>
> {
    /**
     * When editing an item, store the new attributes when no item is found.
     * Otherwise, the item will not be updated.
     * @default false
     */
    patchUnknownItem?: boolean

    /**
     * When using a custom key format for storing items,
     * define these methods for converting the key to a cache id and back.
     */
    convert?: CacheStoreConvertOptions<C>

    /**
     * Add this prefix to all cache items in the binding.
     * @default ''
     */
    prefix?: string

    /**
     * When a bulk handler is not provided in the binding, control whether the single actions can be run.
     *
     * Example: on a cache `bulkPut` is called. Since this is the same as `items.map(item => put(item))`
     * this option can stop if a cache binding has no `bulkPut` handler to prevent `put` from being called `length(items)`.
     *
     * Options:
     * - `'warn'`: log when using a bulk handler without binding handler.
     * Can be useful to determine if a binding has any handlers to not get high platform bills.
     * - `'error'`: throw an error when using a bulk handler without binding handler.
     * - `true`: returns an empty response for all handlers without a bulk binding handler.
     * - `false`: always allow a handler to use a bulk binding handler if available and otherwise the default handlers.
     * - `string[]`: only require bulk cache handlers for these handler.\
     * Options: `bulkGet`, `bulkPut`, `bulkDelete`, `deleteAll`, `entries`
     * - `undefined`: only allow the bulk get, put and delete handlers to use the default handlers if a bulk binding handler is not available.
     * @default undefined
     */
    requireBulkHandler?: boolean | string[] | 'warn' | 'error' | undefined
}

export class CacheStoreShared<
    IsAsync extends boolean,
    Value,
    C extends Record<string, unknown> = { key: string },
    ListOptions extends CacheStoreBindingListOptions = CacheStoreBindingListOptions,
> {
    protected promise: PromiseManager<IsAsync>

    protected local: CacheStoreBindingMemory<IsAsync, Value, CacheStoreBindingListOptions> | null = null

    /**
     * The binding used for persistent storage of cache values.
     * Defaults to storing the values in the process memory.
     */
    public binding: CacheStoreBinding<IsAsync, Value, ListOptions>

    /**
     * Options for the cache.
     * Can be used to control how the cache behaves on edits
     * or other options for custom cache items.
     */
    public options: Required<CacheStoreSharedOptions<C>>

    protected static createOptionsWithConverter<C extends Record<string, unknown>> (
        converter: CacheStoreConvertOptions<C>,
        options: CacheStoreSharedOptions<C> | undefined,
    ): Required<CacheStoreSharedOptions<C>> {
        return {
            convert: options?.convert ?? converter,
            patchUnknownItem: options?.patchUnknownItem ?? false,
            prefix: options?.prefix ?? '',
            requireBulkHandler: options?.requireBulkHandler ?? undefined,
        }
    }

    public constructor (
        async: IsAsync,
        binding?: CacheStoreBinding<IsAsync, Value, ListOptions>,
        options?: CacheStoreSharedOptions<C>,
    ) {
        this.binding = binding ?? new CacheStoreBindingMemory<IsAsync, Value, ListOptions>(async)
        this.promise = new PromiseManager(async)

        this.options = CacheStoreShared.createOptionsWithConverter({
            fromKey: (key) => <C><unknown>({ key }),
            toKey: (...input) => input[0] as string,
            toKeyFromObject: (input) => input['key'] as string,
        }, options)

        if (this.binding.isAsync !== async) {
            throw new Error('Cache is not in sync with the binding')
        }
    }

    private isBulkHandlerRequired (handler: string): boolean {
        const permission = this.options.requireBulkHandler
        const message = `Cache is using a bulk method without a binding handler on: ${handler}`

        if (permission === 'error') {
            throw new Error(message)
        } else if (permission === 'warn') {
            console.warn(message)
            return false
        }

        return Array.isArray(permission)
            ? permission.includes(handler)
            : (permission ?? !['bulkGet', 'bulkPut', 'bulkDelete'].includes(handler))
    }

    /**
     * @returns whether this cache is using an async binding.
     */
    public isAsync <Typed extends boolean = false>(): If<Typed, IsAsync, boolean> {
        return this.binding.isAsync
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Deletes all values.
     *
     * If the {@link binding} has not configured a `deleteAll` handler and is allowed by `requireBulkHandler` option,
     * the `list` and `bulkDelete` handler will be used.
     * If the `bulkDelete` handler is not present, (if allowed) `delete` will be called for all items.
     */
    public deleteAll (): IfAsync<IsAsync, void> {
        if (this.binding.deleteAll) {
            return this.binding.deleteAll()
        } else if (this.isBulkHandlerRequired('deleteAll')) {
            return void 0 as IfAsync<IsAsync, void>
        }

        return this.promise.consume(this._listAll(undefined), result => {
            return this.promise.chain(this.bulkDelete(result.flat(1)), () => {})
        })
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Delete a value.
     * @param args The identifier of the value.
     * Use the converter options for handling custom values.
     */
    public delete(...args: ObjValueTuple<C>): IfAsync<IsAsync, void> {
        return this.binding.delete(this.options.prefix + this.options.convert.toKey(...args))
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Sets a value.
     * @param args The identifier with the value.
     * Use the converter options for handling custom values.
     */
    public put(...args: [...ObjValueTuple<C>, value: Value, options?: { metadata?: object }]): IfAsync<IsAsync, void> {
        // @ts-expect-error Test if this error is correct
        const { keys, options, value } = parseTupleKey(args, getKeyLength(this.options))
        const key = this.options.convert.toKey(...keys)

        return this.binding.put(this.options.prefix + key, value, options)
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Gets a value.
     * @param args The identifier of the value.
     * Use the converter options for handling custom values.
     */
    public get(...args: ObjValueTuple<C>): IfAsync<IsAsync, Value | undefined> {
        return this.binding.get(this.options.prefix + this.options.convert.toKey(...args))
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Gets a value with metadata.
     * If the binding has not configured a `getWithMetadata` handler, metadata will be `undefined`.
     * @param args The identifier of the value.
     * Use the converter options for handling custom values.
     */
    public getWithMetadata(...args: ObjValueTuple<C>): IfAsync<IsAsync, { value: Value, metadata: object | undefined } | undefined> {
        if (this.binding.getWithMetadata != undefined) {
            return this.binding.getWithMetadata(this.options.prefix + this.options.convert.toKey(...args))
        } else {
            return this.promise.consume(this.get(...args), (value) => {
                return value === undefined ? undefined : { value, metadata: undefined }
            })
        }
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Check if an item is in the cache.
     * @param args The identifier of the item.
     * Use the converter options for handling custom values.
     */
    public has (...args: ObjValueTuple<C>): IfAsync<IsAsync, boolean> {
        return this.promise.consume(this.get(...args), item => item != undefined)
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Edits a value. Uses the {@link options}.patchUnknownItem to control how unknown values are edited.
     * @param args The identifier of the value with the new (partial) item.
     * Use the converter options for handling custom values.
     */
    public edit(...args: [...ObjValueTuple<C>, value: Partial<Value> | ((item: Value | undefined) => Value), options?: { metadata?: object }]) {
        // @ts-expect-error Test if this error is correct
        const { keys, options, value } = parseTupleKey(args, getKeyLength(this.options))

        return this.promise.consume(this.getWithMetadata(...keys), (item) => {
            if (item == undefined && !this.options.patchUnknownItem) return undefined
            const merged = typeof value === 'function'
                ? value(item?.value)
                : typeof item?.value === 'object'
                    ? { ...(item.value ?? {}), ...value } as Value
                    : value as Value // seems to be typed correctly

            return this.promise.chain(this.put(...[...keys, merged, options ?? { metadata: item?.metadata ?? {} }]), () => {
                return merged
            })
        })
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Sets the values for multiple items.
     *
     * If the {@link binding} has not configured a `bulkPut` handler and is allowed by `requireBulkHandler` option, the `put` handler will be used for all items.
     * @param items List of identifiers with the values.
     * Use the converter options for handling custom values.
     */
    public bulkPut(items: (C & { value: Value, options?: { metadata?: object } })[]): IfAsync<IsAsync, void> {
        if (items.length === 0) {
            return void 0 as IfAsync<IsAsync, void>
        }

        const converted = items.map(item => ({
            key: this.options.prefix + this.options.convert.toKeyFromObject(item),
            value: item.value,
            ...(item.options ? { options: item.options } : {}),
        }))
        if (this.binding.bulkPut != undefined) {
            return this.binding.bulkPut(converted)
        } else if (this.isBulkHandlerRequired('bulkPut')) {
            return void 0 as IfAsync<IsAsync, void>
        }

        return this.promise.consume(this.promise.all(converted.map(({ key, value, options }) => {
            return this.binding.put(key, value, options)
        })), () => {})
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Gets the values for multiple items.
     *
     * If the {@link binding} has not configured a `bulkGet` handler and is allowed by `requireBulkHandler` option, the `getWithMetadata`/`get` handler will be used for all items.
     * @param keys List of identifiers.
     * Use the converter options for handling custom values.
     */
    public bulkGet(keys: C[]): IfAsync<IsAsync, ((C & {
        key: string
        value: Value
        metadata: object | undefined
    }) | undefined)[]> {
        if (keys.length === 0) {
            return [] as IfAsync<IsAsync, never[]>
        }

        const converted = keys.map(item => {
            return this.options.prefix + this.options.convert.toKeyFromObject(item)
        })
        if (this.binding.bulkGet != undefined) {
            return this.promise.consume(this.binding.bulkGet(converted), values => values.map(value => {
                if (!value) return undefined
                else return {
                    ...this.options.convert.fromKey(value.key),
                    ...value,
                }
            }))
        } else if (this.isBulkHandlerRequired('bulkGet')) {
            return [] as IfAsync<IsAsync, never[]>
        }

        return this.promise.consume(this.promise.all(converted.map(key => {
            if (this.binding.getWithMetadata != undefined) {
                return this.promise.consume(this.binding.getWithMetadata(key), value => {
                    return value ? {
                        ...this.options.convert.fromKey(key),
                        key,
                        value: value.value,
                        metadata: value.metadata,
                    } : undefined
                })
            } else {
                return this.promise.consume(this.binding.get(key), value => {
                    return value === undefined
                        ? undefined
                        : { ...this.options.convert.fromKey(key), value, key, metadata: undefined } as C & { key: string, value: Value, metadata: undefined }
                })
            }
        })), result => result)
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Deletes the values for multiple items.
     *
     * If the {@link binding} has not configured a `bulkDelete` handler and is allowed by `requireBulkHandler` option, the `delete` handler will be used for all items.
     * @param keys List of identifiers.
     * Use the converter options for handling custom values.
     */
    public bulkDelete(keys: C[]): IfAsync<IsAsync, void> {
        if (keys.length === 0) {
            return void 0 as IfAsync<IsAsync, void>
        }

        const converted = keys.map(key => this.options.prefix + this.options.convert.toKeyFromObject(key))
        if (this.binding.bulkDelete != undefined) {
            return this.binding.bulkDelete(converted)
        } else if (this.isBulkHandlerRequired('bulkDelete')) {
            return void 0 as IfAsync<IsAsync, void>
        }

        return this.promise.consume(this.promise.all(converted.map(key => {
            return this.binding.delete(key)
        })), () => {})
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Gets the values for all items.
     *
     * If the {@link binding} has not configured a `entries` handler (or the `entries` handler is not allowed by `requireBulkHandler` option),
     * a combination of `list` & `bulkGet` will be called or if not allowed, an empty list will be returned.
     */
    public entries (): IfAsync<IsAsync, IteratorObject<C & { value: Value; metadata: object | undefined; }>> {
        if (this.binding.entries != undefined) {
            return this.promise.consume(this.binding.entries(), result => {
                return result.map(([key, { value, metadata }]) => ({
                    ...this.options.convert.fromKey(key),
                    value,
                    metadata,
                }))
            })
        } else if (this.isBulkHandlerRequired('entries')) {
            return Iterator.from([]) as unknown as IfAsync<IsAsync, IteratorObject<C & {
                value: Value
                metadata: object | undefined
            }>>
        }

        return this.promise.consume(this._listAll(undefined), listResult => {
            const keys = listResult.flat()
            if (keys.length === 0) return Iterator.from([])

            return this.promise.chain(this.bulkGet(keys), result => {
                if (result.length === 0) return Iterator.from([])

                // TODO: emit missing event?
                const entries = result.filter(n => n != undefined).map(({ key, value, metadata }) => ({
                    ...this.options.convert.fromKey(key),
                    value,
                    metadata,
                }))

                return Iterator.from(entries)
            })
        })
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * List the keys present in this cache.
     *
     * If the {@link binding} has not configured a `list` handler, an empty list will be returned.
     * @param options Options for filtering / paginating the result
     */
    public list (options?: ListOptions): IfAsync<IsAsync, {
        result: (C & { metadata: object | undefined })[]
        cursor?: string
        truncated?: boolean
    }> {
        if (this.binding.list == undefined) {
            return { result: [] } as IfAsync<IsAsync, { result: [] }>
        }

        const prefix = this.options.prefix + (options?.prefix ?? '')

        return this.promise.consume(this.binding.list({
            ...options,
            limit: options?.limit && this.binding.listLimit
                ? Math.min(options.limit, this.binding.listLimit)
                : options?.limit,
            prefix: prefix.length > 0 ? prefix : undefined,
        } as ListOptions), ({ keys, ...output }) => {
            return {
                ...output,
                result: keys.map(({ key, metadata }) => ({ metadata, ...this.options.convert.fromKey(key) })),
            }
        })
    }

    protected _listAll (
        options: Omit<ListOptions, 'cursor'> | undefined,
        responses: (C & { metadata: object | undefined })[][] = [],
        cursor?: string,
        list?: (options?: ListOptions) => IfAsync<IsAsync, {
            result: (C & { metadata: object | undefined })[]
            cursor?: string
            truncated?: boolean
        }>,
    ): IfAsync<IsAsync, (C & { metadata: object | undefined })[][]> {
        const listFn = (options?: ListOptions) => list ? list(options) : this.list(options)

        return this.promise.consume(listFn({
            ...(cursor ? { cursor } : {}),
            ...options,
        } as ListOptions), (response) => {
            if ((response.truncated != undefined && !response.truncated) || response.cursor == undefined) {
                return responses.concat(response.result)
            }

            return this.promise.chain(
                this._listAll(options, responses.concat(response.result), response.cursor, list),
                (result) => result,
            )
        })
    }

    protected equals <T extends Value | { value: Value; metadata: object | undefined } = Value>(
        base: T,
        comparison: T,
    ): boolean {
        if (typeof base === 'object' && !!base && 'value' in base && 'metadata' in base) {
            if (typeof comparison === 'object' && !!comparison && 'value' in comparison && 'metadata' in comparison) {
                return (
                    (base.metadata == undefined && comparison.metadata == undefined)
                    || (!!base.metadata && !!comparison.metadata && JSON.stringify(base.metadata) == JSON.stringify(comparison.metadata))
                ) && (
                    !!base.value && !!comparison.value && JSON.stringify(base.value) === JSON.stringify(comparison.value)
                )
            }
        }

        return !!base && !!comparison && JSON.stringify(base) === JSON.stringify(comparison)
    }

    protected withPrefix (prefix: string) {
        const store = new CacheStoreShared<IsAsync, Value, C, ListOptions>(
            this.isAsync<true>(),
            this.binding,
            { ...this.options, prefix: this.options.prefix ?? '' + prefix },
        )

        return store
    }

    public static createSync<Value, Store extends typeof CacheStoreShared<false, Value>>(
        store: Store,
        binding?: CacheStoreBinding<false, Value>,
        options?: Partial<typeof store['prototype']['options']>,
    ) {
        return new store(false, binding, options) as unknown as InstanceType<Store>
    }

    public static createAsync<Value, Store extends typeof CacheStoreShared<true, Value>>(
        store: Store,
        binding?: CacheStoreBinding<true, Value>,
        options?: Partial<typeof store['prototype']['options']>,
    ) {
        return new store(true, binding, options) as unknown as InstanceType<Store>
    }
}

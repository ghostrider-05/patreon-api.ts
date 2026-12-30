import type { IfAsync } from '../internals/promise'

export interface CacheStoreBindingListOptions {
    prefix?: string | undefined
    limit?: number
    cursor?: string
}

interface CacheStoreBindingPutOptions {
    metadata?: object
}

export interface CacheStoreBinding<
    IsAsync extends boolean,
    Value,
    ListOptions extends CacheStoreBindingListOptions = CacheStoreBindingListOptions,
> {
    isAsync: IsAsync

    /**
     * Option to limit the result size of the {@link list} method for the limit parameter.
     * @default undefined
     */
    listLimit?: number | undefined

    /**
     * Store the value from the client to an external resource
     * @param key The key that has information about the item type and id
     * @param value The value to store
     * @param options Options for storing this item, such as metadata
     */
    put(key: string, value: Value, options?: CacheStoreBindingPutOptions): IfAsync<IsAsync, void>

    /**
     * Method to retrieve the stored value.
     * @param key The key that has information about the item type and id
     */
    get(key: string): IfAsync<IsAsync, Value | undefined>

    /**
     * Method to retrieve the stored value with its metadata.
     * @param key The key that has information about the item type and id
     */
    getWithMetadata?(key: string): IfAsync<IsAsync, { value: Value, metadata: object | undefined } | undefined>

    delete(key: string): IfAsync<IsAsync, void>

    list?(options?: ListOptions): IfAsync<IsAsync, {
        keys: { key: string; metadata: object | undefined }[]
        cursor?: string
        truncated?: boolean
    }>

    bulkPut?(items: {
        key: string
        value: Value
        options?: CacheStoreBindingPutOptions
    }[]): IfAsync<IsAsync, void>
    bulkGet?(keys: string[]): IfAsync<IsAsync, ({
        key: string
        value: Value
        metadata: object | undefined
    } | undefined)[]>
    bulkDelete?(keys: string[]): IfAsync<IsAsync, void>

    deleteAll?(): IfAsync<IsAsync, void>
    entries?(): IfAsync<IsAsync, IteratorObject<[
        string,
        { value: Value; metadata: object | undefined },
    ]>>
}

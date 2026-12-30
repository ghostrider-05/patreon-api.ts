/* eslint-disable jsdoc/check-param-names */
import { RequestMethod } from '../../../oauth/v2'
import { WebhookPayload } from '../../../payloads/v2'
import type {
    GetNormalizedResponsePayload,
    GetSimplifiedResponsePayload,
} from '../../../payloads/v2/normalized/payload'
import { PatreonWebhookTrigger } from '../../../webhooks/v2'

import {
    type AttributeItem,
    type ItemMap,
    type ItemType,
} from '../item'

import type {
    WriteResourcePayload,
    WriteResourceResponse,
    WriteResourceType,
} from '../modifiable'

import { BasePatreonQuery, GetResponsePayload } from '../query'

import type {
    Relationship,
    RelationshipFields,
    RelationshipFieldsToItem,
    RelationshipFieldToFieldType,
} from '../relationships'

import {
    RelationshipsUtils,
    type CacheStoreBinding,
    type CacheItem,
    type StringifiedRelationships,
    matchRelationships,
    toArray,
} from './internals/relationships'

import {
    convertNormalizedResource,
    type NormalizedCacheResource,
} from './internals/normalized'

import {
    type IfAsync,
} from './internals/promise'

import {
    CacheStoreShared,
    type CacheStoreSharedOptions,
} from './shared'

export interface CacheStoreEventMap {
    /**
     * Emitted when the initial items have been stored in the cache
     */
    ready: []

    /**
     * Emitted when an item is not found in the cache
     */
    missingItem: [type: ItemType, id: string]

    /**
     * Emitted when a request has no mocked attributes for a method.
     */
    missingMockedAttributes: [
        path: {
            id: string | null
            resource: WriteResourceType
        },
    ]
}

// interface Sweeper {
//     lifetime: number
//     interval: number
//     filter: (item) => boolean
// }

// interface Limits {
//     maxSize: number
// }

export interface CacheStoreItem<T extends ItemType> extends CacheItem<T> {
    type: T
    id: string
}

export interface CacheStoreOptions extends Omit<CacheStoreSharedOptions<{ id: string; type: ItemType }>, 'convert'> {
    events?: NodeJS.EventEmitter<CacheStoreEventMap> | undefined
    requestSyncOptions?: {
        /**
         * Throw an error if no mocked attributes are generated.
         * @default false
         */
        requireMockAttributes?: boolean
        /**
         * The allowed request methods used for syncing requests.
         * Set to an empty array to disable syncing all requests.
         *
         * Note: this will sync actions based on the request body, so it is not recommended to allow GET requests.
         * @default ['DELETE', 'POST', 'PATCH']
         */
        allowedMethods?: RequestMethod[]
    }
    // sweepers?: {}
    // limits?: {}
    /**
     * Adds items to the cache on constructing the cache.
     * Will call the `bulkPut` handler each time and emit the `ready` event when done.
     */
    initial?: {
        [T in ItemType]: CacheStoreItem<T>
    }[ItemType][]
}

interface CacheStoreItemInput extends Record<string, unknown> {
    id: string
    type: ItemType
}

export class CacheStore<IsAsync extends boolean>
    extends CacheStoreShared<IsAsync, CacheItem<ItemType>, { type: ItemType; id: string; }> {
    public override options: Required<Omit<CacheStoreOptions, 'events' | 'initial'>>
        & Pick<CacheStoreOptions, 'events'>
        & Required<Pick<CacheStoreSharedOptions<CacheStoreItemInput>, 'convert'>>

    public constructor (
        async: IsAsync,
        binding?: CacheStoreBinding<IsAsync, CacheItem<ItemType>>,
        options?: CacheStoreOptions,
    ) {
        const parentOptions = CacheStore.createOptionsWithConverter<{ type: ItemType; id: string }>({
            toKeyFromObject: (options) => options.type + '/' + options.id,
            toKey: (type, id) => type + '/' + id,
            fromKey: (key) => {
                const [type, id] = key.split('/')
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                return { type: type! as ItemType, id: id! }
            },
        }, options)

        super(async, binding, parentOptions)

        this.options = {
            events: options?.events,
            requestSyncOptions: options?.requestSyncOptions ?? {},
            ...parentOptions,
        }

        this.promise.consume(this.bulkPut(options?.initial ?? []), () => {
            this.options.events?.emit('ready')
        })
    }

    // ---- binding methods ----

    public override put<T extends ItemType>(type: T, id: string, value: CacheItem<T>) {
        return super.put(type, id, value, { metadata: value.relationships })
    }

    public override edit<T extends ItemType>(type: T, id: string, value: Partial<ItemMap[T]>) {
        return super.edit(type, id, (stored) => ({
            item: { ...(stored?.item ?? {}), ...value },
            relationships: stored?.relationships ?? {},
        })) as IfAsync<IsAsync, CacheItem<T> | undefined>
    }

    public override get<T extends ItemType>(type: T, id: string) {
        return super.get(type, id) as IfAsync<IsAsync, CacheItem<T> | undefined>
    }

    public override has<T extends ItemType>(type: T, id: string) {
        return super.has(type, id) as IfAsync<IsAsync, boolean>
    }

    public override getWithMetadata<T extends ItemType>(type: T, id: string) {
        return super.getWithMetadata(type, id) as IfAsync<IsAsync, { value: CacheItem<T>, metadata: object } | undefined>
    }

    // @ts-expect-error Incorrect overwrite
    public override bulkPut<T extends ItemType>(items: CacheStoreItem<T>[]): IfAsync<IsAsync, void> {
        const keys = items.map(item => {
            const { id, type, ...value } = item

            return {
                type,
                id,
                value,
                options: {
                    metadata: value.relationships,
                }
            }
        })

        return super.bulkPut(keys)
    }

    // @ts-expect-error Incorrect overwrite
    public override bulkGet<T extends ItemType> (keys: {
        type: T
        id: string
    }[]): IfAsync<IsAsync, ({ key: string, value: CacheStoreItem<T>, type: T, id: string } | undefined)[]> {
        return this.promise.consume(super.bulkGet(keys), items => items.map(item => {
            if (!item) return undefined
            const { type, id } = this.options.convert.fromKey(item.key)
            return {
                key: item.key,
                type,
                id,
                value: {
                    item: item.value.item,
                    relationships: item.value.relationships,
                    type,
                    id,
                }
            }
        })) as IfAsync<IsAsync, ({
            id: string
            type: T
            key: string
            value: CacheStoreItem<T>
        } | undefined)[]>
    }

    // ---- relationship methods ----

    /**
     * List all resources (with certain relationships) of a resource type
     * If the binding has no list method implemented, an empty array is always returned.
     * @param resources The resources to list, optionally with required relationships to other resources/types.
     * @returns The matched ids + type combinations for the resources in the cache.
     */
    // @ts-expect-error A different list implementation
    public override list (
        resources: {
            type: ItemType
            id?: string | string[]
            relationships:
                | { id?: string | string[] | null; type: ItemType }[]
                | StringifiedRelationships<ItemType>
        }[],
    ): IfAsync<IsAsync, { id: string; type: ItemType }[]> {
        if (this.binding.list == undefined) return [] as IfAsync<IsAsync, []>

        const uniqueTypes: ItemType[] = [...new Set(resources.map(t => t.type))]
        const keys = this.promise.all(uniqueTypes.map(prefix => super._listAll({
            prefix,
        }, [], undefined, (...args) => super.list(...args))))

        return this.promise.consume(keys, results => {
            return results.flat(2).filter(result => {
                return resources.some(option => {
                    const relationships = result.metadata as StringifiedRelationships<ItemType>
                    const isValidItem = option.type === result.type
                        && (option.id ? toArray(option.id).includes(result.id) : true)

                    return isValidItem && matchRelationships(
                        { type: result.type, relationships },
                        option.relationships,
                    )
                })
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            }).map(({ metadata, ...output}) => output)
        })
    }

    /**
     * List all resources (with certain relationships) of a resource type
     * If the binding has no list method implemented, an empty array is always returned.
     * @param resources The resources to list, optionally with required relationships to other resources/ types.
     * @returns The matched ids + type with value combinations for the resources in the cache.
     */
    protected listWithValues (
        resources: {
            type: ItemType
            id?: string | string[]
            relationships:
                | { id?: string | string[] | null; type: ItemType }[]
                | StringifiedRelationships<ItemType>
        }[],
    ): IfAsync<IsAsync, { [T in ItemType]: { id: string; type: T; item: CacheItem<T> } }[ItemType][]> {
        return this.promise.consume(this.list(resources), (results) => {
            if (results.length === 0) return []

            return this.promise.chain(this.bulkGet(results), items => {
                return items.filter((item, index): item is NonNullable<typeof item> => {
                    if (item == undefined) {
                        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                        const { type, id } = results[index]!
                        this.options.events?.emit('missingItem', type, id)
                        return false
                    } else return true
                }).map(({ value: { id, type, item, relationships } }) => ({ type, id, item: { item, relationships } }) as {
                    [T in ItemType]: { id: string; type: T; item: CacheItem<T> }
                }[ItemType])
            })
        })
    }

    /**
     * Get the item(s) in a resource for a relationship
     * @param type The type of the resource
     * @param id The id of the resource
     * @param related The relation name to get
     * @returns
     * - `undefined` when the resource is not found
     * - `null` when the relationship is not defined on the resource
     * - `items` can have undefined items, that item is not in the cache found.
     */
    public getRelated<
        T extends keyof ItemMap,
        R extends RelationshipFields<T>
    >(type: T, id: string, related: R): IfAsync<IsAsync,
        | { type: 'item', items: { value: CacheItem<RelationshipFieldToFieldType<T, R>> | undefined, id: string }[] }
        | { type: 'array', items: { value: CacheItem<RelationshipFieldToFieldType<T, R>> | undefined, id: string }[] }
        | null
        | undefined
    > {
        return this.promise.consume(this.get(type, id), (result) => {
            if (result == undefined) return undefined
            const converted = RelationshipsUtils.parse(type, result.relationships)

            const ids = result.relationships[related]
            if (ids == null) return null

            if (Array.isArray(ids)) {
                return this.promise.chain(this.promise.all(ids.map(id => {
                    return this.get<RelationshipFieldToFieldType<T, R>>(converted.map[related], id)
                })), (items) => {
                    return {
                        type: 'array',
                        items: items.map((value, index) => ({
                            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                            id: ids[index]!,
                            value,
                        }))
                    }
                })
            } else {
                return this.promise.chain(
                    this.get<RelationshipFieldToFieldType<T, R>>(converted.map[related], ids),
                    (item) => ({
                        type: 'item',
                        items: [{
                            id: <string>ids,
                            value: item,
                        }],
                    })
                )
            }
        })
    }

    /**
     * Get all items in the cache related to an item.
     * If no `list` method is present on the binding, an empty array will always be returned.
     * @param resourceId The id of the original item
     * @param resourceType The type of the original item
     * @param type The type of the related items to search
     * @returns A list of `type` resources
     */
    public getRelatedToResource<
        T extends keyof ItemMap,
        R extends RelationshipFieldsToItem<T>
    >(resourceType: T, resourceId: string, type: R) {
        return this.list([{
            type,
            relationships: [{
                id: resourceId,
                type: resourceType,
            }]
        }]) as IfAsync<IsAsync, { id: string; type: R }[]>
    }

    public getRelationships<T extends keyof ItemMap> (
        type: T,
        relationships: StringifiedRelationships<T>,
    ): IfAsync<IsAsync, Relationship<T, RelationshipFields<T>> & {
        items: {
            [R in RelationshipFields<R>]: {
                id: string
                type: RelationshipFieldToFieldType<T, R>
                item: CacheItem<RelationshipFieldToFieldType<T, R>>
            }
        }[RelationshipFields<T>][]
    }> {
        const converted = RelationshipsUtils.parse(type, relationships)

        const resources = converted.fields.flatMap(relation => {
            if (relationships[relation] == null) return []

            return {
                type: converted.map[relation],
                id: relationships[relation],
                relationships: [],
            }
        })

        return this.promise.consume(this.listWithValues(resources), result => ({ items: result as {
            [R in RelationshipFields<R>]: {
                id: string
                type: RelationshipFieldToFieldType<T, R>
                item: CacheItem<RelationshipFieldToFieldType<T, R>>
            }
        }[RelationshipFields<T>][], relationships: converted.relationships }))
    }

    // ---- resource methods ----
    // TODO: add methods for filtering on attribute

    public getResource<T extends ItemType> (type: T, id: string): IfAsync<IsAsync, {
        data: { attributes: Partial<ItemMap[T]> } & Relationship<T, RelationshipFields<T>>
        included: {
            [R in RelationshipFields<R>]: {
                id: string
                type: RelationshipFieldToFieldType<T, R>
                item: CacheItem<RelationshipFieldToFieldType<T, R>>
            }
        }[RelationshipFields<T>][]
    } | undefined> {
        return this.promise.consume(this.get(type, id), (item) => {
            if (!item) return undefined

            return this.promise.chain(this.getRelationships(type, item.relationships), (relations) => {
                return {
                    data: {
                        attributes: item.item,
                        relationships: relations.relationships,
                    },
                    included: relations.items,
                }
            })
        })
    }

    public getResources<T extends ItemType> (items: { type: T, id: string }[]): IfAsync<IsAsync, {
        data: ({ attributes: Partial<ItemMap[T]> } & Relationship<T, RelationshipFields<T>>)[]
        included: {
            [R in RelationshipFields<R>]: {
                id: string
                type: RelationshipFieldToFieldType<T, R>
                item: CacheItem<RelationshipFieldToFieldType<T, R>>
            }
        }[RelationshipFields<T>][]
    }> {
        return this.promise.consume(this.bulkGet(items), (cacheItems) => {
            const filteredItems = cacheItems.filter((item, index) => {
                if (item == undefined && items[index] != undefined) {
                    this.options.events?.emit('missingItem', items[index].type, items[index].id)
                }
                return item != undefined
            })

            return this.promise.chain(this.promise.all(filteredItems.map(item => {
                return this.getRelationships(item.type, item.value.relationships)
            })), (result) => {
                return {
                    data: result.map((item, index) => ({
                        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                        attributes: filteredItems[index]!.value.item,
                        relationships: item.relationships,
                    })),
                    included: result.flatMap(item => item.items),
                }
            })
        })
    }

    /**
     * Synchronize a resource with the cache.
     * This method is used by {@link syncRequest}
     * @param attributeItem The item with attributes (and relationships)
     * @returns a promise for async storage
     */
    public syncResource<T extends ItemType, R extends RelationshipFields<T>> (
        attributeItem: AttributeItem<T, Partial<ItemMap[T]>> & Partial<Relationship<T, R>>,
    ): IfAsync<IsAsync, void> {
        const { id, type, attributes } = attributeItem

        return this.promise.consume(this.get(type, id), (item => {
            return this.promise.chain(this.put(type, id, {
                item: {
                    ...(item?.item ?? {}),
                    ...attributes,
                },
                relationships: {
                    ...(item?.relationships ?? {}),
                    ...(attributeItem.relationships
                        ? RelationshipsUtils.stringify<T, R>(attributeItem.relationships)
                        : {}
                    ),
                },
            }), () => { })
        }))
    }

    // eslint-disable-next-line jsdoc/require-returns, jsdoc/require-param
    /**
     * Sync the request body to the cache, updating the resource with the changes. For the following methods actions are done:
     * - `DELETE`: delete the resource in the cache
     * - `PATCH`: updates the resource (attributes and relationships)
     * - `POST`: creates the resource in the cache
     * @param request The request data
     * @param path Path data extracted from the API route
     * @throws {Error} when `path.id` is `null`. For `POST` requests, use the new id as path id
     * @throws {Error} when the request body is `null` for non-`DELETE` requests
     * @throws {Error} when `options.requests.syncOptions.requireMockAttributes` is `true` and no mock attributes are generated.
     */
    public syncRequest<
        R extends RequestMethod = RequestMethod,
        T extends WriteResourceType = WriteResourceType,
    > (
        request: {
            method: R
            body: WriteResourcePayload<T, R> | null
        },
        path: {
            id: string
            resource: T
            mockAttributes?: Partial<{
                [M in RequestMethod]: (body: WriteResourcePayload<T, M>) => WriteResourceResponse<T>
            }>
        }
    ): IfAsync<IsAsync, void> {
        const syncOptions = this.options.requestSyncOptions
        const allowedMethods = syncOptions?.allowedMethods
            ?? [RequestMethod.Delete, RequestMethod.Patch, RequestMethod.Post]

        if (allowedMethods != undefined && !allowedMethods.includes(request.method)) {
            return void 0 as IfAsync<IsAsync, void>
        }

        if (path.id == null) {
            throw new Error('Missing id of resource ' + path.resource + ' to update in cache')
        }

        if (request.method === RequestMethod.Delete) {
            return this.delete(path.resource, path.id)
        }

        if (request.body == null) {
            throw new Error('Missing request body to sync with cache')
        }

        const mockedRoute = path.mockAttributes?.[request.method as RequestMethod]
        // @ts-expect-error Type error on intersection of body
        const mockedAttributes = mockedRoute?.(request.body)

        if (mockedAttributes != undefined) {
            return this.syncResource({ ...mockedAttributes.data, id: path.id })
        }

        this.options.events?.emit('missingMockedAttributes', path)

        if (syncOptions?.requireMockAttributes) {
            throw new Error('Failed to find mocked attributes for resource: ' + path.resource)
        }

        // enable checking later again
        return this.syncResource(<never>{ ...(<object>request.body.data), id: path.id })
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Sync a raw, normalized, or simplified response to the cache.
     * @param payload The response data
     */
    public syncResponse<Query extends BasePatreonQuery> (
        payload:
            | GetResponsePayload<Query>
            | GetNormalizedResponsePayload<Query>
            | GetSimplifiedResponsePayload<Query>
    ) {
        if ('pagination' in payload) {
            const resources = payload.data.flatMap(item => convertNormalizedResource(item as NormalizedCacheResource))
            return this.promise.consume(this.promise.all(resources.map(item => this.syncResource(item))), () => {})
        }

        if (!('data' in payload)) {
            const resources = convertNormalizedResource(payload as NormalizedCacheResource)
            return this.promise.consume(this.promise.all(resources.map(item => this.syncResource(item))), () => {})
        }

        const rawPayload = payload as GetResponsePayload<Query>
        const attributeItems = toArray(rawPayload.data)

        return this.promise.consume(this.promise.all(
            attributeItems.map(item => this.syncResource(item))
        ), () => {
            if ('included' in rawPayload && Array.isArray(rawPayload.included)) {
                return this.promise.chain(this.promise.all(
                    rawPayload.included.map(item => this.syncResource(item))
                ), () => {})
            }
        })
    }

    // eslint-disable-next-line jsdoc/require-returns
    /**
     * Sync the request body to the cache, updating the resource with the changes. For the following triggers actions are done:
     * - `*:delete`: delete the resource in the cache
     * - `*:update`: updates the resource (attributes and relationships)
     * - `*:create`/`*:publish`: creates the resource in the cache
     * @param request The request data
     * @param request.payload The request body from the webhook
     * @param request.trigger The request trigger from the headers
     * @throws {Error} when `request.payload.data.id` is `null`
     * @throws {Error} when the request payload is `null` for non-`*:delete` triggers
     * @throws {Error} when `options.requests.syncOptions.requireMockAttributes` is `true` and no mock attributes are generated.
     */
    public syncWebhook (
        request: { payload: WebhookPayload, trigger: PatreonWebhookTrigger },
    ): IfAsync<IsAsync, void> {
        const methodMap: Record<string, RequestMethod> = {
            'delete': RequestMethod.Delete,
            'update': RequestMethod.Patch,
            'create': RequestMethod.Post,
            'publish': RequestMethod.Post,
        }
        const method = methodMap[request.trigger.split(':').at(-1) ?? 'invalid']
        if (method == undefined) throw new Error('Invalid webhook trigger: ' + request.trigger)

        const { id: resourceId, type: resourceType } = request.payload.data

        return this.syncRequest(
            // @ts-expect-error TODO: check if sync request works with webhook payload
            { method, body: request.payload },
            { id: resourceId, type: resourceType },
        )
    }
}

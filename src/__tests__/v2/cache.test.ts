import EventEmitter from 'node:events'

import { describe, expect, test, vi } from 'vitest'

import {
    CacheStore,
    CacheStoreShared,
    CacheTokenStore,
    PatreonWebhookTrigger,
    RequestMethod,
    Type,
    normalizeFromQuery,
    simplifyFromQuery,
} from '../../v2'
import type {
    CacheItem,
    CacheStoreEventMap,
    GetResponsePayload,
    QueryBuilder,
    WebhookPayload,
} from '../../v2'

import type { ItemType } from '../../schemas/v2/item'

import { DefaultBinding } from '../../schemas/v2/cache/bindings/memory'
import { RelationshipsUtils } from '../../schemas/v2/cache/internals/relationships'

describe('relationships util', () => {
    const original = {
        benefits: { data: null },
        tiers: { data: [{ id: 'tier_id', type: <const>Type.Tier }] },
        creator: { data: { id: 'creator_id', type: <const>Type.User }, links: { related: '' } },
    }

    const stringified = {
        benefits: null,
        tiers: ['tier_id'],
        creator: 'creator_id',
    }

    test('stringify', () => {
        expect(RelationshipsUtils.stringify<'campaign', 'benefits' | 'creator' | 'tiers'>(original)).toEqual(stringified)
    })

    test('parse', () => {
        expect(RelationshipsUtils.parse('campaign', stringified).relationships).toEqual(original)
    })
})

describe('shared cache', () => {
    const syncCache = new CacheStoreShared<false, string>(false, undefined, {})

    test('options', () => {
        expect(syncCache.options.patchUnknownItem).toEqual(false)
    })

    test('cache factory', () => {
        class CustomCache<IsAsync extends boolean> extends CacheStoreShared<IsAsync, { value: string }> {}

        const sync = CacheStoreShared.createSync(CustomCache<false>)
        const async = CacheStoreShared.createAsync(CustomCache<true>)
    
        expect(sync).toBeInstanceOf(CustomCache)
        expect(async).toBeInstanceOf(CustomCache)

        expect(sync.isAsync()).toBeFalsy()
        expect(async.isAsync()).toBeTruthy()
    })

    test('item read', () => {
        const id = '_id', value = 'cached value'

        syncCache.put(id, value)
        expect(syncCache.get(id)).toEqual(value)
        expect(syncCache.get('unknown_value')).toBeUndefined()
    })

    test('item has', () => {
        const id = '_id', value = 'cached value'

        syncCache.put(id, value)
        expect(syncCache.has(id)).toEqual(true)
        expect(syncCache.has('unknown_value')).toBe(false)
    })

    test('item edit', () => {
        const id = '_id'
        const cache = new CacheStoreShared<false, string>(false)

        cache.put(id, 'old value')
        expect(cache.edit(id, 'new value')).toEqual('new value')
        expect(cache.get(id)).toEqual('new value')
    })

    test('item edit callback preserves metadata', () => {
        const cache = new CacheStoreShared<false, { count: number }>(false)

        cache.put('item', { count: 1 }, { metadata: { origin: 'test' } })

        expect(cache.edit('item', item => ({ count: (item?.count ?? 0) + 1 }))).toEqual({ count: 2 })
        expect(cache.getWithMetadata('item')).toEqual({
            value: { count: 2 },
            metadata: { origin: 'test' },
        })
    })

    test('edit unknown item only when patching is enabled', () => {
        const cache = new CacheStoreShared<false, string>(false, new DefaultBinding<false, string>(false))
        const patchingCache = new CacheStoreShared<false, string>(
            false,
            new DefaultBinding<false, string>(false),
            { patchUnknownItem: true },
        )

        expect(cache.edit('unknown', 'value')).toBeUndefined()
        expect(patchingCache.edit('unknown', 'value')).toEqual('value')
        expect(patchingCache.get('unknown')).toEqual('value')
    })

    test('metadata fallback preserves falsy values', () => {
        const cache = new CacheStoreShared<false, number | null>(
            false,
            new DefaultBinding<false, number | null>(false),
        )

        cache.put('zero', 0)
        cache.put('null', null)

        expect(cache.getWithMetadata('zero')).toEqual({ value: 0, metadata: undefined })
        expect(cache.getWithMetadata('null')).toEqual({ value: null, metadata: undefined })
        expect(cache.bulkGet([{ key: 'zero' }, { key: 'null' }])).toEqual([
            { key: 'zero', value: 0, metadata: undefined },
            { key: 'null', value: null, metadata: undefined },
        ])
    })

    test('optional binding readers return empty results', () => {
        const cache = new CacheStoreShared<false, string>(false, new DefaultBinding<false, string>(false))

        expect([...cache.entries()]).toEqual([])
        expect(cache.list()).toEqual({ result: [] })

        const memoryCache = new CacheStoreShared<false, string>(false)
        memoryCache.put('item', 'value', { metadata: { origin: 'test' } })
        expect([...memoryCache.entries()]).toEqual([{
            key: 'item',
            value: 'value',
            metadata: { origin: 'test' },
        }])
        expect(memoryCache.list({ prefix: 'item', limit: 1 })).toEqual({
            result: [{ key: 'item', metadata: { origin: 'test' } }],
        })

        const fallbackCache = new CacheStoreShared<false, string>(
            false,
            new DefaultBinding<false, string>(false),
            { requireBulkHandler: false },
        )
        expect([...fallbackCache.entries()]).toEqual([])

        class ListBinding extends DefaultBinding<false, string> {
            public list () {
                return {
                    keys: [...this.cache.keys()].map(key => ({
                        key,
                        metadata: this.cache.get(key)?.metadata,
                    })),
                }
            }
        }

        const listCache = new CacheStoreShared<false, string>(
            false,
            new ListBinding(false),
            { requireBulkHandler: false },
        )
        listCache.put('listed', 'value')
        expect([...listCache.entries()]).toEqual([{
            key: 'listed',
            value: 'value',
            metadata: undefined,
        }])
        listCache.deleteAll()
        expect(listCache.get('listed')).toBeUndefined()
    })

    test('required bulk handlers do not use single-item fallbacks', () => {
        const cache = new CacheStoreShared<false, string>(
            false,
            new DefaultBinding<false, string>(false),
            { requireBulkHandler: true },
        )
        const keys = [{ key: 'item' }]

        cache.put('item', 'original')
        cache.bulkPut([{ key: 'item', value: 'replacement' }])

        expect(cache.bulkGet(keys)).toEqual([])
        cache.bulkDelete(keys)
        cache.deleteAll()
        expect(cache.get('item')).toBe('original')
        expect([...cache.entries()]).toEqual([])
    })

    test('bulk handler requirements can target one operation', () => {
        const cache = new CacheStoreShared<false, string>(
            false,
            new DefaultBinding<false, string>(false),
            { requireBulkHandler: ['bulkGet'] },
        )
        const keys = [{ key: 'item' }]

        cache.bulkPut([{ key: 'item', value: 'value' }])
        expect(cache.get('item')).toBe('value')
        expect(cache.bulkGet(keys)).toEqual([])

        cache.bulkDelete(keys)
        expect(cache.get('item')).toBeUndefined()
    })

    test('error policy rejects missing bulk handlers', () => {
        const cache = new CacheStoreShared<false, string>(
            false,
            new DefaultBinding<false, string>(false),
            { requireBulkHandler: 'error' },
        )
        const keys = [{ key: 'item' }]

        expect(() => cache.bulkPut([{ key: 'item', value: 'value' }])).toThrow('on: bulkPut')
        expect(() => cache.bulkGet(keys)).toThrow('on: bulkGet')
        expect(() => cache.bulkDelete(keys)).toThrow('on: bulkDelete')
        expect(() => cache.deleteAll()).toThrow('on: deleteAll')
        expect(() => cache.entries()).toThrow('on: entries')
    })

    test('warn policy reports missing handlers and uses fallbacks', () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const cache = new CacheStoreShared<false, string>(
                false,
                new DefaultBinding<false, string>(false),
                { requireBulkHandler: 'warn' },
            )
            const keys = [{ key: 'item' }]

            cache.bulkPut([{ key: 'item', value: 'value' }])
            expect(cache.bulkGet(keys)).toEqual([{ key: 'item', value: 'value', metadata: undefined }])
            cache.bulkDelete(keys)
            expect(cache.get('item')).toBeUndefined()
            expect(warning).toHaveBeenCalledTimes(3)
        } finally {
            warning.mockRestore()
        }
    })

    test('item delete', () => {
        const id = '_id'

        syncCache.put(id, 'new value')
        syncCache.delete(id)
        expect(syncCache.get(id)).toBeUndefined()
    })

    test('bulk operations', () => {
        const pairs = Array.from({ length: 10 }, (_, i) => ({
            key: i.toString(),
            value: i.toString(),
        }))

        const keys = pairs.map(p => ({ key: p.key }))

        syncCache.bulkPut(pairs)

        syncCache.bulkPut([])
        expect(syncCache.bulkDelete([])).toBeUndefined()
        expect(syncCache.bulkGet([])).toEqual([])

        expect(syncCache.bulkGet(keys)).toEqual(pairs)
        syncCache.bulkDelete(keys)
        expect(syncCache.bulkGet(keys)).toEqual(keys.map(() => undefined))
    })

    test('bulk operations: no binding methods', () => {
        const syncCache = new CacheStoreShared<false, string>(false, new DefaultBinding<false, string>(false), {})

        const pairs = Array.from({ length: 10 }, (_, i) => ({
            key: i.toString(),
            value: i.toString(),
        }))

        const keys = pairs.map(p => ({ key: p.key }))

        syncCache.bulkPut(pairs)

        syncCache.bulkPut([])
        expect(syncCache.bulkDelete([])).toBeUndefined()
        expect(syncCache.bulkGet([])).toEqual([])

        expect(syncCache.bulkGet(keys)).toEqual(pairs)
        syncCache.bulkDelete(keys)
        expect(syncCache.bulkGet(keys)).toEqual(keys.map(() => undefined))
    })

    test('bulk operations: delete all', () => {
        const binding = new CacheStoreShared<false, string>(false)
        const limitedBinding = new CacheStoreShared<false, string>(false, new DefaultBinding<false, string>(false), {})

        const pairs = Array.from({ length: 10 }, (_, i) => ({
            key: i.toString(),
            value: i.toString(),
        }))

        const keys = pairs.map(p => ({ key: p.key }))

        binding.bulkPut(pairs)
        limitedBinding.bulkPut(pairs)

        binding.deleteAll()
        limitedBinding.deleteAll()

        expect(limitedBinding.bulkGet(keys)).toEqual(pairs)
        expect(binding.bulkGet(keys)).toEqual(keys.map(() => undefined))
    })
})

describe('token cache', () => {
    test('read a token', () => {
        const cache = new CacheTokenStore(true)

        expect(cache.get('creator_token')).toBeUndefined()
    })
})

describe('item cache', () => {
    test('with initial items', async () => {
        let isReady = false

        const events = new EventEmitter<CacheStoreEventMap>()
        events.on('ready', () => { isReady = true })

        const store = new CacheStore(true, undefined, {
            events,
            initial: [{
                id: 'id',
                type: 'campaign',
                relationships: {},
                item: {
                    is_monthly: true,
                },
            }]
        })

        while (!isReady) {
            await new Promise(resolve => setTimeout(resolve, 10))
        }

        expect(await store.get('campaign', 'id')).toBeDefined()
        expect(await store.has('campaign', 'id')).toEqual(true)
        expect(await store.bulkGet([{ id: 'id', type: 'campaign' }])).toEqual([{
            id: 'id',
            key: 'campaign/id',
            type: 'campaign',
            value: {
                id: 'id',
                type: 'campaign',
                item: {
                    is_monthly: true,
                },
                relationships: {},
            },
        }])
    })

    describe('shared binding methods', () => {
        const cache = new CacheStore(true)

        test('edit', async () => {
            await cache.put('campaign', 'campaign_id', {
                item: { is_monthly: true, patron_count: 1 },
                relationships: {
                    benefits: null,
                    creator: 'user_id',
                },
            })

            const result = await cache.edit('campaign', 'campaign_id', {
                is_monthly: false,
                is_charged_immediately: true,
            })

            expect(result).toEqual({
                item: {
                    is_monthly: false,
                    is_charged_immediately: true,
                    patron_count: 1,
                },
                relationships: {
                    benefits: null,
                    creator: 'user_id',
                },
            })
        })
    })

    describe('relationship methods', () => {
        test('finds resources by relationship with the default binding', async () => {
            const cache = new CacheStore(true)

            await cache.put('campaign', 'campaign_id', {
                item: {},
                relationships: { creator: 'user_id' },
            })

            await expect(cache.getRelatedToResource('user', 'user_id', Type.Campaign))
                .resolves.toEqual([{ type: 'campaign', id: 'campaign_id' }])
        })

        test('returns no reverse relationships when the binding cannot list keys', () => {
            const cache = new CacheStore<false>(
                false,
                new DefaultBinding<false, CacheItem<ItemType>>(false),
            )

            expect(cache.getRelatedToResource('user', 'user_id', Type.Campaign)).toEqual([])
        })

        test('includes every item from a to-many relationship', async () => {
            const cache = new CacheStore(true)

            await cache.put('campaign', 'campaign_id', {
                item: {},
                relationships: { tiers: ['tier_1', 'tier_2'] },
            })
            await cache.put('tier', 'tier_1', { item: {}, relationships: {} })
            await cache.put('tier', 'tier_2', { item: {}, relationships: {} })

            const resource = await cache.getResource('campaign', 'campaign_id')

            expect(resource?.included.map(({ id }) => id)).toEqual(['tier_1', 'tier_2'])
        })

        test('gets single, multiple, missing, and null relationships', async () => {
            const cache = new CacheStore(true)

            await cache.put('campaign', 'campaign_id', {
                item: {},
                relationships: {
                    creator: 'user_id',
                    tiers: ['tier_1', 'missing_tier'],
                    benefits: null,
                },
            })
            await cache.put('user', 'user_id', { item: { is_creator: true }, relationships: {} })
            await cache.put('tier', 'tier_1', { item: {}, relationships: {} })

            expect(await cache.getRelated('campaign', 'missing_campaign', 'creator')).toBeUndefined()
            expect(await cache.getRelated('campaign', 'campaign_id', 'benefits')).toBeNull()
            expect(await cache.getRelated('campaign', 'campaign_id', 'creator')).toEqual({
                type: 'item',
                items: [{
                    id: 'user_id',
                    value: { item: { is_creator: true }, relationships: {} },
                }],
            })
            expect(await cache.getRelated('campaign', 'campaign_id', 'tiers')).toEqual({
                type: 'array',
                items: [
                    { id: 'tier_1', value: { item: {}, relationships: {} } },
                    { id: 'missing_tier', value: undefined },
                ],
            })
        })

        test('gets multiple resources and skips missing ids', async () => {
            const events = new EventEmitter<CacheStoreEventMap>()
            const missingItems: { type: string, id: string }[] = []
            events.on('missingItem', (type, id) => missingItems.push({ type, id }))

            const cache = new CacheStore(true, undefined, { events })

            await cache.put('campaign', 'campaign_id', {
                item: { is_monthly: true },
                relationships: { creator: 'user_id' },
            })
            await cache.put('user', 'user_id', { item: { is_creator: true }, relationships: {} })

            const resources = await cache.getResources([
                { type: 'campaign', id: 'campaign_id' },
                { type: 'campaign', id: 'missing_campaign' },
            ])

            expect(resources.data).toEqual([{
                attributes: { is_monthly: true },
                relationships: {
                    creator: { data: { id: 'user_id', type: 'user' }, links: { related: '' } },
                },
            }])
            expect(resources.included.map(({ id }) => id)).toEqual(['user_id'])
            expect(missingItems).toEqual([{ type: 'campaign', id: 'missing_campaign' }])
            await expect(cache.getResources([])).resolves.toEqual({ data: [], included: [] })
        })
    })

    describe('Sync methods', () => {
        const cache = new CacheStore(true, undefined, {
            initial: [{
                id: 'campaign_id',
                type: 'campaign',
                item: { is_monthly: true },
                relationships: { creator: 'user_id' },
            }],
        })

        test('sync resource', async () => {
            await cache.syncResource({
                type: 'campaign',
                id: 'campaign_id',
                attributes: { is_charged_immediately: true },
                relationships: { benefits: { data: null } },
            })

            const resource = await cache.getResource('campaign', 'campaign_id')
            expect(resource).toEqual({
                data: {
                    attributes: {
                        is_monthly: true,
                        is_charged_immediately: true,
                    },
                    relationships: {
                        benefits: { data: null },
                        creator: { 
                            data: { type: 'user', id: 'user_id' },
                            links: { related: '' },
                        },
                    },
                },
                included: [],
            })
        })

        test('sync resource with relationship', async () => {
            await cache.syncResource({
                type: 'campaign',
                id: 'campaign_id',
                attributes: { is_charged_immediately: true },
                relationships: {
                    benefits: { data: null },
                    creator: { data: { type: Type.User, id: 'user_id' }, links: { related: '' } },
                },
            })

            await cache.syncResource({
                type: 'user',
                id: 'user_id',
                attributes: { is_creator: true },
            })

            const resource = await cache.getResource('campaign', 'campaign_id')
            expect(resource).toEqual({
                data: {
                    attributes: {
                        is_monthly: true,
                        is_charged_immediately: true,
                    },
                    relationships: {
                        benefits: { data: null },
                        creator: { 
                            data: { type: 'user', id: 'user_id' },
                            links: { related: '' },
                        },
                    },
                },
                included: [{
                    type: 'user',
                    id: 'user_id',
                    item: {
                        item: { is_creator: true },
                        relationships: {},
                    } satisfies CacheItem<'user'>
                }],
            })
        })

        test('sync response stores data and included resources', async () => {
            const cache = new CacheStore(true)

            await cache.syncResponse<QueryBuilder<Type.Campaign, false, 'creator'>>({
                links: { self: '' },
                data: {
                    id: 'campaign_id',
                    type: Type.Campaign,
                    attributes: {},
                    relationships: {
                        creator: {
                            data: { id: 'user_id', type: Type.User },
                            links: { related: '' },
                        },
                    },
                },
                included: [{
                    id: 'user_id',
                    type: Type.User,
                    attributes: {},
                }],
            })

            await expect(cache.getResource('campaign', 'campaign_id')).resolves.toEqual({
                data: {
                    attributes: {},
                    relationships: {
                        creator: { data: { id: 'user_id', type: Type.User }, links: { related: '' } },
                    },
                },
                included: [{
                    id: 'user_id',
                    type: Type.User,
                    item: { item: {}, relationships: {} },
                }],
            })
        })

        test('sync response accepts normalized resources and caches included relationships', async () => {
            const payload = {
                links: { self: '' },
                data: {
                    id: 'campaign_id',
                    type: Type.Campaign,
                    attributes: {
                        patron_count: 7,
                        discord_server_id: 'server_id',
                    },
                    relationships: {
                        creator: {
                            data: { id: 'user_id', type: Type.User },
                            links: { related: '' },
                        },
                    },
                },
                included: [{
                    id: 'user_id',
                    type: Type.User,
                    attributes: { full_name: 'Creator' },
                }],
            } satisfies GetResponsePayload<QueryBuilder<Type.Campaign, false, 'creator'>>
            const cache = new CacheStore(true)

            await cache.syncResponse<QueryBuilder<Type.Campaign, false, 'creator'>>(
                normalizeFromQuery<QueryBuilder<Type.Campaign, false, 'creator'>>(payload),
            )

            expect(await cache.get('campaign', 'campaign_id')).toEqual({
                item: { patron_count: 7, discord_server_id: 'server_id' },
                relationships: { creator: 'user_id' },
            })
            expect(await cache.get('user', 'user_id')).toEqual({
                item: { full_name: 'Creator' },
                relationships: {},
            })
        })

        test('sync response accepts simplified list data', async () => {
            const payload = {
                data: [{
                    id: 'campaign_id',
                    type: Type.Campaign,
                    attributes: {
                        patron_count: 7,
                        discord_server_id: 'server_id',
                    },
                    relationships: {
                        creator: {
                            data: { id: 'user_id', type: Type.User },
                            links: { related: '' },
                        },
                    },
                }],
                included: [{
                    id: 'user_id',
                    type: Type.User,
                    attributes: { full_name: 'Creator' },
                }],
                meta: {
                    pagination: {
                        total: 1,
                        cursors: { next: null },
                    },
                },
            } satisfies GetResponsePayload<QueryBuilder<Type.Campaign, true, 'creator'>>
            const cache = new CacheStore(true)

            await cache.syncResponse<QueryBuilder<Type.Campaign, true, 'creator'>>(
                simplifyFromQuery<QueryBuilder<Type.Campaign, true, 'creator'>>(payload),
            )

            expect(await cache.get('campaign', 'campaign_id')).toEqual({
                item: { patron_count: 7, discord_server_id: 'server_id' },
                relationships: { creator: 'user_id' },
            })
            expect(await cache.get('user', 'user_id')).toEqual({
                item: { full_name: 'Creator' },
                relationships: {},
            })
        })

        test('sync response maps camel-cased relationship fields', async () => {
            const payload = {
                data: [{
                    id: 'member_id',
                    type: Type.Member,
                    attributes: { full_name: 'Patron' },
                    relationships: {
                        currently_entitled_tiers: {
                            data: [{ id: 'tier_id', type: Type.Tier }],
                        },
                    },
                }],
                included: [{
                    id: 'tier_id',
                    type: Type.Tier,
                    attributes: { title: 'Supporter' },
                }],
                meta: {
                    pagination: {
                        total: 1,
                        cursors: { next: null },
                    },
                },
            } satisfies GetResponsePayload<QueryBuilder<Type.Member, true, 'currently_entitled_tiers'>>
            const cache = new CacheStore(true)

            await cache.syncResponse<QueryBuilder<Type.Member, true, 'currently_entitled_tiers'>>(
                simplifyFromQuery<QueryBuilder<Type.Member, true, 'currently_entitled_tiers'>>(payload),
            )

            expect(await cache.get('member', 'member_id')).toEqual({
                item: { full_name: 'Patron' },
                relationships: { currently_entitled_tiers: ['tier_id'] },
            })
            expect(await cache.get('tier', 'tier_id')).toEqual({
                item: { title: 'Supporter' },
                relationships: {},
            })
        })

        test('sync webhook update stores its resource', async () => {
            const cache = new CacheStore(true)
            const payload = {
                links: { self: '' },
                data: {
                    id: 'member_id',
                    type: Type.Member,
                    attributes: {
                        campaign_lifetime_support_cents: null,
                        currently_entitled_amount_cents: 0,
                        email: null,
                        full_name: null,
                        is_follower: null,
                        is_free_trial: null,
                        is_gifted: false,
                        last_charge_date: null,
                        last_charge_status: null,
                        lifetime_support_cents: null,
                        next_charge_date: null,
                        note: '',
                        patron_status: null,
                        pledge_cadence: null,
                        pledge_relationship_start: null,
                        will_pay_amount_cents: 0,
                    },
                    relationships: {
                        address: { data: null },
                        campaign: { data: null },
                        user: { data: null },
                        pledge_history: { data: null },
                        currently_entitled_tiers: { data: null },
                    },
                },
                included: [],
            } satisfies WebhookPayload

            await cache.syncWebhook({
                payload,
                trigger: PatreonWebhookTrigger.MemberUpdated,
            })

            expect(await cache.get('member', 'member_id')).toEqual({
                item: payload.data.attributes,
                relationships: {
                    address: null,
                    campaign: null,
                    user: null,
                    pledge_history: null,
                    currently_entitled_tiers: null,
                },
            })
        })

        test('sync request: GET request', async () => {
            await cache.syncRequest(
                { body: null, method: RequestMethod.Get },
                { id: 'webhook_id', resource: Type.Webhook }
            )

            const item = await cache.get('webhook', 'webhook_id')
            expect(item).toBeUndefined()
        })

        test('sync request: POST request with no body', async () => {
            await expect(async () => await cache.syncRequest(
                { body: null, method: RequestMethod.Post },
                { id: 'webhook_id', resource: Type.Webhook }
            )).rejects.toThrow('Missing request body to sync with cache')
        })

        test('sync request: POST request with no id', async () => {
            await expect(async () => await cache.syncRequest(
                { body: null, method: RequestMethod.Post },
                {
                    // @ts-expect-error Verify runtime validation rejects null ids from untyped callers.
                    id: null,
                    resource: Type.Webhook,
                }
            )).rejects.toThrow('Missing id of resource webhook to update in cache')
        })

        test('sync request: POST request with no mocked attributes', async () => {
            const events = new EventEmitter<CacheStoreEventMap>()
            const missingPaths: { id: string | null, resource: Type }[] = []
            events.on('missingMockedAttributes', path => missingPaths.push(path))

            const cache = new CacheStore(true, undefined, {
                events,
                requestSyncOptions: {
                    requireMockAttributes: true,
                },
            })

            await expect(async () => await cache.syncRequest(
                { body: { data: {
                    type: Type.Webhook,
                    attributes: {
                        triggers: [],
                        uri: 'https://mywebsite.com',
                    },
                    relationships: {
                        campaign: {
                            data: {
                                id: 'campaign_id',
                                type: Type.Campaign,
                            }
                        }
                    }
                } }, method: RequestMethod.Post },
                { id: 'webhook_id', resource: Type.Webhook }
            )).rejects.toThrow('Failed to find mocked attributes for resource: webhook')
            expect(missingPaths).toEqual([{ id: 'webhook_id', resource: Type.Webhook }])
        })

        test('sync request: DELETE request', async () => {
            await cache.syncResource({
                type: 'webhook',
                id: 'webhook_id_1',
                attributes: { secret: 'secret' },
            })

            const resource = await cache.get('webhook', 'webhook_id_1')
            expect(resource).toBeDefined()

            await cache.syncRequest(
                { body: null, method: RequestMethod.Delete },
                { id: 'webhook_id_1', resource: Type.Webhook }
            )

            const item = await cache.get('webhook', 'webhook_id_1')
            expect(item).toBeUndefined()
        })
    })
})

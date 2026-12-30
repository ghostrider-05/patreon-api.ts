/* eslint-disable jsdoc/require-jsdoc */
import type { AttributeItem, ItemMap, ItemType } from '../../item'
import { QueryBuilder } from '../../query'
import type { Relationship, RelationshipFields } from '../../relationships'

export interface NormalizedCacheResource extends Record<string, unknown> {
    id: string
    type: ItemType
}

type CacheSyncItem<T extends ItemType> =
    AttributeItem<T, Partial<ItemMap[T]>>
    & Partial<Relationship<T, RelationshipFields<T>>>

type AnyCacheSyncItem = {
    [T in ItemType]: CacheSyncItem<T>
}[ItemType]

function isNormalizedCacheResource (value: unknown): value is NormalizedCacheResource {
    return typeof value === 'object' && value !== null
        && 'id' in value && typeof value.id === 'string'
        && 'type' in value && typeof value.type === 'string'
}

function toSnakeCase (key: string): string {
    return key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase())
}

function requireRelatedResource (
    value: unknown,
    expectedType: ItemType,
    field: string,
    owner: NormalizedCacheResource,
): NormalizedCacheResource {
    if (!isNormalizedCacheResource(value) || value.type !== expectedType) {
        throw new TypeError(`Invalid normalized relationship "${field}" on ${owner.type}/${owner.id}`)
    }

    return value
}

/**
 * Converts a transformed resource into the API-resource shape consumed by the cache.
 * @param resource A normalized or simplified resource.
 * @returns The resource to sync and any embedded related resources.
 */
export function convertNormalizedResource<T extends ItemType> (
    resource: NormalizedCacheResource & { type: T },
): AnyCacheSyncItem[] {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, type, ...data } = resource
    const relationMap = QueryBuilder.createRelationMap(type)

    const attributes: Record<string, unknown> = {}
    const relationships: Record<string, unknown> = {}
    const relatedResources: NormalizedCacheResource[] = []

    for (const [sourceKey, value] of Object.entries(data)) {
        if (sourceKey === 'link') continue

        const key = toSnakeCase(sourceKey)
        const relationField = Object.keys(relationMap)
            .find((relation): relation is RelationshipFields<T> => relation === key)

        if (relationField === undefined) {
            attributes[key] = value
            continue
        }

        if (value === null) {
            relationships[relationField] = { data: null }
            continue
        }

        const expectedType = relationMap[relationField]
        if (Array.isArray(value)) {
            const related = value.map(child => requireRelatedResource(child, expectedType, sourceKey, resource))
            relatedResources.push(...related)
            relationships[relationField] = {
                data: related.map(({ id, type }) => ({ id, type })),
            }
        } else {
            const related = requireRelatedResource(value, expectedType, sourceKey, resource)
            relatedResources.push(related)
            relationships[relationField] = {
                data: { id: related.id, type: related.type },
            }
        }
    }

    const item = {
        id: resource.id,
        type: resource.type,
        attributes: attributes as Partial<ItemMap[T]>,
        relationships: relationships as Relationship<T, RelationshipFields<T>>['relationships'],
    } satisfies CacheSyncItem<T>

    return [
        item as AnyCacheSyncItem,
        ...relatedResources.flatMap(related => convertNormalizedResource(related)),
    ]
}

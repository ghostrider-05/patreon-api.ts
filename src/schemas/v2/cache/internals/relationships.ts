import { type ItemMap, type ItemType } from '../../item'

import { QueryBuilder } from '../../query'

import type {
    Relationship,
    RelationshipData,
    RelationshipFields,
    RelationshipFieldToFieldType,
    RelationshipTypeFields,
} from '../../relationships'

export type {
    CacheStoreBinding,
} from '../bindings/types'

import type { ObjValueTuple } from '../../../../utils/fields'

export interface CacheStoreConvertOptions<
    O extends Record<string, unknown> = Record<string, unknown>
> {
    toKey (...args: ObjValueTuple<O>): string
    fromKey (key: string): O
    toKeyFromObject (key: O): string
}

export type StringifiedRelationships<T extends ItemType, F extends RelationshipFields<T> = RelationshipFields<T>> = {
    [R in keyof Relationship<T, F>['relationships']]?: (
        Relationship<T, F>['relationships'][R]['data'] extends infer K
            ? NonNullable<K> extends unknown[]
                ? string[]
                : string
            : never
    ) | null
}

export type CacheItem<T extends ItemType> = {
    item: Partial<ItemMap[T]>
    relationships: StringifiedRelationships<T>
}

export const toArray = <T>(input: T | T[]): T[] => Array.isArray(input) ? input : [input]

export const RelationshipsUtils = {
    isParseable <T extends ItemType, F extends RelationshipFields<T>>(
        relationships: StringifiedRelationships<T, F> | Relationship<T, F>
    ): relationships is Relationship<T, F> {
        return 'relationships' in relationships
    },
    stringify <
        T extends ItemType,
        F extends RelationshipFields<T>
    >(relationships: Relationship<T, F>['relationships']): StringifiedRelationships<T, F> {
        return Object.entries<Relationship<T, F>['relationships']>(relationships).reduce((output, [key, value]) => {
            // ignore the links attributes
            const data = (<{ data: RelationshipData<T, F> }>value)['data']

            return {
                ...output,
                [key]: data == null ? null : (Array.isArray(data) ? data.map(d => d.id) : data.id)
            }
        }, {})
    },
    parse<
        T extends ItemType,
        F extends RelationshipFields<T>,
    > (
        type: T,
        relationships: StringifiedRelationships<T, F>,
    ): Relationship<T, F> & {
            fields: RelationshipFields<T>[]
            map: { [R in RelationshipFields<T>]: RelationshipFieldToFieldType<T, R> }
        } {
        const relationFields = Object.keys(relationships) as F[]
        const relationMap = QueryBuilder.createRelationMap(type)

        return {
            fields: Object.keys(relationMap) as F[],
            map: relationMap,
            relationships: relationFields.reduce<Relationship<T, F>['relationships']>((obj, key) => {
                const ids = relationships[key]
                return {
                    ...obj,
                    [key]: ids == null ? { data: null } : (Array.isArray(ids)
                        ? { data: ids.map(id => ({ id, type: relationMap[key] })) }
                        : { data: { id: ids, type: relationMap[key] }, links: { related: '' } })
                }
            }, {} as never)
        }
    },
}

// eslint-disable-next-line jsdoc/require-jsdoc
function getRelationshipFilters <T extends ItemType = ItemType>(
    type: T,
    filter:
        | StringifiedRelationships<T>
        | Relationship<T, RelationshipFields<T>>
        | { id?: string | string[] | null, type: RelationshipTypeFields<T> }[],
): { id?: string | string[] | null, type: RelationshipTypeFields<T> }[] {
    if (Array.isArray(filter)) return filter
    const map = RelationshipsUtils.isParseable(filter)
        ? RelationshipsUtils.stringify(filter)
        : filter

    return Object.entries<StringifiedRelationships<T>[RelationshipFields<T>]>(map).map(([key, id]) => {
        return {
            type: QueryBuilder.convertRelationToType(type, key as RelationshipFields<T>),
            ...(id === undefined ? {} : { id }),
        }
    })
}

// eslint-disable-next-line jsdoc/require-jsdoc
export function matchRelationships <T extends ItemType = ItemType>(
    item: { type: T; relationships: StringifiedRelationships<T> },
    filter:
        | StringifiedRelationships<T>
        | Relationship<T, RelationshipFields<T>>
        | { id?: string | string[] | null, type: RelationshipTypeFields<T> }[],
) {
    const filters = getRelationshipFilters(item.type, filter)
    if (filters.length === 0) return true

    return filters.some(filter => {
        const field = QueryBuilder.convertTypeToRelation(item.type, filter.type)
        if (!(field in item.relationships)) return false

        const id = item.relationships[field]
        if (id === undefined) return true
        else if (id === null && filter.id === null) return true
        else if (Array.isArray(id) && filter.id) return toArray(filter.id).every(fId => id.includes(fId))
        else if (typeof id === 'string' && typeof filter.id === 'string') return id === filter.id
        else return false
    })
}

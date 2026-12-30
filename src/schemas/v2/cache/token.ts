import type { Oauth2StoredToken } from '../../../oauth/v2'

import type { CacheStoreBinding } from './internals/relationships'

import {
    CacheStoreShared,
    type CacheStoreSharedOptions,
} from './shared'

export class CacheTokenStore<IsAsync extends boolean> extends CacheStoreShared<IsAsync, Oauth2StoredToken> {
    public constructor (
        async: IsAsync,
        binding?: CacheStoreBinding<IsAsync, Oauth2StoredToken>,
        options?: CacheStoreSharedOptions<{ key: string }>,
    ) {
        super(async, binding, options)
    }
}

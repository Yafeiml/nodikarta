// Server-side only. Invoke after the channel has authenticated a private sender.
// Do not register this function as a model tool or forward incoming chat headers.
import {createHmac} from 'node:crypto';

function checkedId(value) {
    if (typeof value !== 'string' || value.trim() !== value || !value ||
        value.length > 512 || /[\p{C}]/u.test(value))
        throw new TypeError('A stable, nonempty account identifier is required');
    return value;
}

export function customerHeaders(channelKey, channel, accountId) {
    if (!(channelKey instanceof Uint8Array) || channelKey.byteLength !== 32)
        throw new TypeError('Use a persistent random 32-byte channel key');
    // The namespace includes the channel deployment and tenant. The subject
    // must be immutable and never reused, including after account deletion.
    const data = JSON.stringify(['nodicarta/customer/v1', checkedId(channel), checkedId(accountId)]);
    const digest = createHmac('sha256',channelKey).update(data,'utf8').digest('hex').toUpperCase();
    return Object.freeze({'X-Nodicarta-Customer': 'ncu_' + digest});
}

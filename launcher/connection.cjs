'use strict';

const {isIPv4} = require('node:net');

// Only canonical IP literals may opt in. Never trust a hostname based on
// its spelling, a DNS lookup, or URL parsing of shorthand/octal addresses.
function coreAddress(input) {
    const invalid = () => { throw Error('Use an HTTPS Core URL, a loopback URL or a private IPv4 HTTP address.'); };
    const parts = typeof input==='string' && /^(https?):\/\/([^\s\\/?#@]+)(?:\/|\/mcp\/?)?$/i.exec(input);
    if (!parts || /[\x00-\x1f\x7f]/.test(input)) invalid();
    let endpoint;
    try { endpoint=new URL(input); } catch { invalid(); }
    if (endpoint.port==='0' || parts[2].endsWith(':')) invalid();
    const url=new URL('/mcp',endpoint).href;
    if (endpoint.protocol==='https:') return {url};
    const host=endpoint.hostname;
    if (parts[2].replace(/:\d+$/,'').toLowerCase()!==host) invalid();
    if (['localhost','127.0.0.1','[::1]'].includes(host)) return {url};
    if (!isIPv4(host)) invalid();
    const [first,second]=host.split('.').map(Number);
    if (first===10 || first===172 && second>=16 && second<=31 || first===192 && second===168)
        return {url,lanApproval:url};
    invalid();
}

function checkConnection({url,lanApproval}) {
    const expected=coreAddress(url);
    if (url!==expected.url || lanApproval!==expected.lanApproval)
        throw Error('Use HTTPS or confirm this exact LAN HTTP address in nodicarta login.');
}

module.exports={coreAddress,checkConnection};

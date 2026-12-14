export function record(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

export function id(value) {
    if ((typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
        (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value))) return String(value);
    throw new Error('Invalid provider identifier');
}

export function kickoff(value) {
    const time = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(time)) throw new Error('Invalid fixture kickoff');
    return time;
}

export function team(value, name, logo) {
    if (!record(value)) throw new Error('Invalid provider team');
    return { id: id(value.id), name, logo: logo ?? null };
}

export function count(value, fallback) {
    if (value == null && fallback !== undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid provider count');
    return value;
}

export function signed(value, fallback) {
    if (value == null && fallback !== undefined) return fallback;
    if (!Number.isSafeInteger(value)) throw new Error('Invalid provider total');
    return value;
}

export const responseLimits = Object.freeze({
    fixtures: Object.freeze({ bytes: 512 * 1024, rows: 512 }),
    standings: Object.freeze({ bytes: 128 * 1024, rows: 64 }),
    results: Object.freeze({ bytes: 1024 * 1024, rows: 768 })
});

export function rows(value, max) {
    if (!Array.isArray(value) || value.length > max) throw new Error('Invalid provider row count');
    return value;
}

export async function readJson(request, url, headers, purpose, maxBytes) {
    const response = await request(url, headers, purpose);
    return readBoundedJson(response, maxBytes);
}

export async function readBoundedJson(response, maxBytes, expectedStatus) {
    const length = response.headers.get('content-length');
    if ((expectedStatus === undefined ? !response.ok : response.status !== expectedStatus) || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Unsuccessful or oversized provider response');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Missing provider response body');

    let bytes = new Uint8Array(0);
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const nextSize = size + value.byteLength;
            if (nextSize > maxBytes) throw new Error('Oversized provider response');
            if (nextSize > bytes.byteLength) {
                const grown = new Uint8Array(Math.min(maxBytes, Math.max(8 * 1024, bytes.byteLength * 2, nextSize)));
                grown.set(bytes.subarray(0, size));
                bytes = grown;
            }
            bytes.set(value, size);
            size = nextSize;
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }

    // Fetch can deliver decoded bytes even when the header describes the compressed payload.
    const encoding = response.headers.get('content-encoding');
    if (length !== null && (!encoding || encoding.toLowerCase() === 'identity') && Number(length) !== size) {
        throw new Error('Incomplete or inconsistent provider response');
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
    if (!record(data)) throw new Error('Invalid provider response');
    return data;
}

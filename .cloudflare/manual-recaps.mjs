// Private editorial KV collection. No request input chooses a namespace or a key.
import rules from '../match-recaps.js';

export const route = '/match-recaps.json';
const key = 'latest';
const ttl = 120;
const retry = 30;
const utf8 = new TextDecoder('utf-8',{fatal:true});

async function limited(stream) {
    if (stream === null) return '[]';
    const reader = stream.getReader();
    const bytes = new Uint8Array(rules.byteLimit);
    let size = 0;
    try {
        while (true) {
            const {done,value} = await reader.read();
            if (done) break;
            if (size + value.byteLength > bytes.length) {
                reader.cancel().catch(()=>{});
                throw Error('Too large');
            }
            bytes.set(value,size);
            size += value.byteLength;
        }
    } finally {
        reader.releaseLock();
    }
    return utf8.decode(bytes.subarray(0,size));
}

function deadline(task, ms) {
    let timer;
    return Promise.race([task,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Timed out')),ms);
    })]).finally(()=>clearTimeout(timer));
}

function response(request, rows, seconds) {
    return new Response(request.method==='HEAD'?null:JSON.stringify(rows), {
        headers:{
            'Content-Type':'application/json; charset=utf-8',
            'X-Content-Type-Options':'nosniff',
            'X-Robots-Tag':'noindex',
            'Cache-Control':seconds>0?'private, max-age='+seconds+', must-revalidate':'no-store'
        }
    });
}

export async function readRecaps(request, store, ctx, cache, now=Date.now) {
    if (!['GET','HEAD'].includes(request.method))
        return new Response(null,{status:405,headers:{Allow:'GET, HEAD','Cache-Control':'no-store'}});
    // Reject cross-site browser subrequests before cache or KV access.
    if (request.headers.get('Sec-Fetch-Site')==='cross-site' &&
        request.headers.get('Sec-Fetch-Mode')!=='navigate')
        return new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
    if (!store || typeof store.get!=='function') return response(request,[],0);
    const origin=new URL(request.url).origin;
    // Use a fixed, versioned cache key. Query strings never multiply KV reads.
    const cacheKey=new Request(origin+route+'?collection=v1');
    try {
        const hit=await deadline(cache.match(cacheKey),400);
        if(hit && hit.status===200){
            const saved=Number(hit.headers.get('x-recap-saved'));
            const lifetime=Number(hit.headers.get('x-recap-lifetime'));
            const age=now()-saved;
            if(Number.isSafeInteger(saved)&&saved>0&&[ttl,retry].includes(lifetime)&&age>=0&&age<lifetime*1000){
                const text=await deadline(limited(hit.body),400);
                const current=now();
                const left=lifetime-Math.ceil((current-saved)/1000);
                if(left>0)return response(request,rules.collection(text,current),Math.min(60,left));
            }
        }
    } catch {
        // A missing or corrupt edge copy never authorizes serving stale items.
    }
    let rows=[], lifetime=ttl;
    try {
        const text=await deadline(store.get(key,{type:'stream',cacheTtl:60}).then(limited),2000);
        rows=rules.collection(text,now());
    } catch {
        lifetime=retry;
    }
    try {
        const snapshot=new Response(JSON.stringify(rows),{headers:{
            'Cache-Control':'public, max-age='+lifetime,
            'x-recap-saved':String(now()),
            'x-recap-lifetime':String(lifetime),
            'Content-Type':'application/json'
        }});
        ctx.waitUntil(cache.put(cacheKey,snapshot).catch(()=>{}));
    } catch {
        // The validated response remains usable without the optional edge cache.
    }
    return response(request,rows,Math.min(60,lifetime));
}

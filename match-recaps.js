// One schema shared by the private file editor, the package guard and the homepage.
const TV96Recaps = (() => {
    'use strict';
    const life = 72 * 3600000;
    function season(time) {
        const local = new Date(time + 10800000);
        const year = local.getUTCFullYear() - Number(local.getUTCMonth() < 6);
        return year + '/' + String(year + 1).slice(-2);
    }
    function video(value) {
        const match = typeof value === 'string' && value.match(/^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})(?:&si=[A-Za-z0-9_-]{1,128})?|youtu\.be\/([A-Za-z0-9_-]{11})(?:\?si=[A-Za-z0-9_-]{1,128})?)$/);
        if (!match) throw Error('Use a clean HTTPS YouTube watch URL or youtu.be link with an 11-character video ID.');
        return 'https://www.youtube.com/watch?v=' + (match[1] || match[2]);
    }
    function record(x, now = Date.now()) {
        if (!x || x.status !== 'Finished' || x.verified !== true) throw Error('Confirm full time and official rights-holder ownership.');
        const when = Date.parse(x.completedAt);
        if (typeof x.completedAt !== 'string' || !Number.isFinite(when) || new Date(when).toISOString() !== x.completedAt || when > now)
            throw Error('Enter the actual completion time, not a future date.');
        if (x.season !== season(when)) throw Error('Season and completion date disagree.');
        if (typeof x.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(x.id)) throw Error('Invalid match ID.');
        const row = {id:x.id, status:x.status, season:x.season, completedAt:x.completedAt};
        for (const field of ['home','away','competition','publisher']) {
            const s = x[field];
            if (typeof s !== 'string' || !s.trim() || s.length > 80 || /[<>\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(s))
                throw Error('Check ' + field + ' (1–80 plain text characters).');
            row[field] = s.trim();
        }
        if (row.home.toLowerCase() === row.away.toLowerCase()) throw Error('Choose two different teams.');
        for (const field of ['homeScore','awayScore']) {
            if (!Number.isInteger(x[field]) || x[field] < 0 || x[field] > 99) throw Error('Scores must be whole numbers, 0–99.');
            row[field] = x[field];
        }
        return {...row, url:video(x.url), verified:true};
    }
    function list(input, now = Date.now(), tolerant = false, strict = false) {
        if (!Array.isArray(input)) throw Error('Expected a JSON list of matches.');
        const ids = new Set(), links = new Set(), fixtures = new Set(), rows = [];
        for (const item of input) {
            try {
                const row = record(item, now);
                if(strict && (Object.keys(item).length!==Object.keys(row).length||
                    Object.keys(row).some(k=>item[k]!==row[k])))
                    throw Error('Use the verified fields and canonical links from the manager.');
                const key = [row.home,row.away].map(s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ')).sort().join('\0') +
                    new Date(Date.parse(row.completedAt)+10800000).toISOString().slice(0,10);
                if (ids.has(row.id.toLowerCase()) || links.has(row.url) || fixtures.has(key)) throw Error('Duplicate fixture, match ID or YouTube video.');
                ids.add(row.id.toLowerCase()); links.add(row.url); fixtures.add(key);
                rows.push(row);
            } catch (err) { if (!tolerant) throw err; }
        }
        return rows.sort((a,b)=>Date.parse(b.completedAt)-Date.parse(a.completedAt));
    }
    function eligible(row, now) {
        const age = now - Date.parse(row.completedAt);
        return row.season === season(now) && age >= 0 && age < life;
    }
    const visible = (input, now=Date.now()) => list(input,now,true).filter(x=>eligible(x,now)).slice(0,12);
    const byteLimit=32768;
    function collection(text,now=Date.now()){
        if(typeof text!=='string'||text.length>byteLimit||new TextEncoder().encode(text).length>byteLimit)
            throw Error('Highlights must fit within 32 KiB.');
        const rows=JSON.parse(text);
        if(!Array.isArray(rows)||rows.length>32)throw Error('Expected a list of at most 32 highlights.');
        return list(rows,now,false,true).filter(x=>eligible(x,now)).slice(0,12);
    }
    return {season,video,record,list,eligible,visible,life,collection,byteLimit};
})();
if (typeof module !== 'undefined') module.exports = TV96Recaps;

if (typeof document !== 'undefined') (() => {
    'use strict';
    const section = document.getElementById('recaps');
    if (!section) return;
    const track = section.querySelector('#recap-cards'), tabs = section.querySelector('.recap-tabs');
    const [back,next] = section.querySelectorAll('.recap-head button');
    const count = section.querySelector('.recap-count');
    const dates = new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',day:'numeric',month:'short',year:'numeric'});
    let data=[], filter='', timer, last='', loading=false;
    function el(tag, cls, text) {
        const node = document.createElement(tag);
        node.className=cls;
        if (text !== undefined) node.textContent=text;
        return node;
    }
    // Original two-tone jersey artwork. No image lookups or club badges.
    function artwork(row) {
        const art=el('div','recap-art');
        art.setAttribute('aria-hidden','true');
        const colors=['#32dcb0','#ff835f','#6ab2ff','#ffd361','#bf9bff','#ff739e'];
        const hue=s=>Array.from(s).reduce((n,c)=>(n*31+c.codePointAt(0))%colors.length,0);
        const home=hue(row.home), away=hue(row.away);
        art.style.setProperty('--home',colors[home]);
        art.style.setProperty('--away',colors[home===away?(away+3)%colors.length:away]);
        for(const team of [row.home,row.away]) {
            const initials=team.split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join('').toUpperCase();
            const shirt=el('span','recap-shirt');
            shirt.append(el('b','',initials));
            art.append(shirt);
        }
        art.append(el('span','recap-play','▶'));
        return art;
    }
    function card(row) {
        const link=el('a','recap-link');
        link.href=row.url; link.target='_blank'; link.rel='noopener noreferrer';
        const time=el('time','',dates.format(new Date(row.completedAt)));
        time.dateTime=row.completedAt;
        const meta=el('div','recap-meta');
        meta.append(el('span','',row.publisher),time);
        link.append(artwork(row),el('div','recap-league',row.competition),
            el('h3','',row.home+' '+row.homeScore+' – '+row.awayScore+' '+row.away),
            meta,el('span','recap-watch','Watch on YouTube ↗'));
        const li=el('li','');li.append(link);return li;
    }
    function controls(){
        back.disabled=track.scrollLeft<2;
        next.disabled=track.scrollLeft+track.clientWidth>=track.scrollWidth-2;
    }
    function slide(direction) {
        const step=track.children[1]?.offsetLeft-track.children[0]?.offsetLeft;
        if(step)track.scrollBy({left:direction*step,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    }
    back.onclick=()=>slide(-1);next.onclick=()=>slide(1);
    track.addEventListener('scroll',controls,{passive:true});
    window.addEventListener('resize',controls);
    function render(){
        clearTimeout(timer);
        const now=Date.now(), all=TV96Recaps.visible(data,now);
        const leagues=[...new Set(all.map(x=>x.competition))];
        if (!leagues.includes(filter)) filter='';
        if(all.length){
            const local=new Date(now+10800000);
            const rollover=Date.UTC(local.getUTCFullYear()+Number(local.getUTCMonth()>=6),6,1)-10800000;
            timer=setTimeout(render,Math.max(1,Math.min(rollover,Date.parse(all.at(-1).completedAt)+TV96Recaps.life)-now+1));
        }
        const key=JSON.stringify([all,filter]);
        if(last===key)return;
        const changed=!last || JSON.parse(last)[1]!==filter;
        last=key;
        const rows=all.filter(x=>!filter||x.competition===filter);
        section.hidden=!rows.length;
        const offset=changed?0:track.scrollLeft;
        track.replaceChildren(...rows.map(card));track.scrollLeft=offset;
        const names=['',...leagues];
        if(tabs.dataset.names!==JSON.stringify(names)){
            tabs.dataset.names=JSON.stringify(names);
            tabs.replaceChildren(...names.map(name=>{
                const button=el('button','',name||'All');
                button.type='button';button.onclick=()=>{filter=name;render()};
                return button;
            }));
        }
        tabs.hidden=leagues.length<2;
        names.forEach((name,i)=>tabs.children[i].setAttribute('aria-pressed',String(name===filter)));
        count.textContent=rows.length+' '+(rows.length===1?'match':'matches');
        controls();
    }
    async function refresh(){
        if(loading||document.hidden)return;
        loading=true;
        try{
            const response=await fetch('/match-recaps.json',{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(5000)});
            if(!response.ok)throw Error();
            data=TV96Recaps.collection(await response.text());
        }catch{data=[]}
        finally{loading=false;render()}
    }
    document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();refresh()}});
    window.addEventListener('pageshow',e=>{if(e.persisted){render();refresh()}});
    refresh();
    setInterval(()=>{if(data.length)refresh()},300000);
})();

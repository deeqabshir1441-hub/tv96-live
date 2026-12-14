// TV96 Live original vector plates. Run from the repository root with Node and Sharp.
const sharp = require('../.cloudflare/node_modules/sharp');
const fs = require('node:fs');
const crypto = require('node:crypto');
const plates = [
  [12,'league-ladder','6233a4','ca98ff','ffdc66','A football beside a rising staircase and a corner flag on a violet pitch'],
  [13,'qualifying-routes','104ec1','62dfff','ffbf66','Four qualifying paths converge towards a football under stadium lights'],
  [14,'league-phase','2636a1','98afff','61ffd0','A football beside 36 markers grouped into three league phase ranking bands'],
  [19,'european-places','00615f','53efca','ffad70','Three diverging routes cross a green football pitch towards separate flags'],
  [22,'playoff','1256a2','65cef2','ff9076','Two opposing arrows meet above a football on the centre spot'],
  [23,'two-legs','a32641','ff9479','ffdb71','Two arrows run in opposite directions around a football to represent a two-leg tie'],
  [32,'academy-training','11615a','80e9be','ff9350','An empty youth academy training pitch with a small goal, practice cones and a football']
];
const ink='#0b1631', white='#fff7e5';
const path=(d,f,s='none',w=0)=>`<path d="${d}" fill="${f}" stroke="${s}" stroke-width="${w}" stroke-linejoin="round"/>`;
const dot=(x,y,r,c)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
const group=(t,body)=>`<g transform="${t}">${body}</g>`;
function ball(x,y,r) {
  const panels=repeat(5,i=>group('rotate('+i*72+')',
    path('M0 -39 V-70 M-29 -83 L-57 -78 L-70 -54 M29 -83 L57 -78 L70 -54','none',ink,2.4)+
    path('M0 -68 L-31 -82 L-21 -102 H21 L31 -82 Z M57 -78 L70 -54 L92 -42 L78 -80Z',ink)));
  return group(`translate(${x} ${y}) scale(${r/100}) rotate(-17)`,
    dot(0,0,101,ink)+dot(0,0,98,white)+'<g clip-path="url(#disc)">'+panels+
    path('M0 -40 L38 -12 L24 33 H-24 L-38 -12 Z',ink)+
    '<g opacity=".22">'+path('M-92 2 Q-22 104 80 -58 Q114 54 10 108 Q-68 111 -92 2','#223b6d')+'</g></g>');
}
function draw([id,name,base,light,accent]) {
  const b='#'+base,l='#'+light,a='#'+accent;
  const flag=(x,y,h,c)=>group(`translate(${x} ${y}) scale(${h/180})`,path('M0 0 V-180','none',white,8)+path('M4 -180 Q46 -200 109 -149 Q64 -160 4 -114 Z',c));
  const cone=(x,y,k)=>group(`translate(${x} ${y}) scale(${k})`,path('M-90 0 L130 8 L35 -16Z',ink)+path('M-80 0 L-50 -22 H50 L80 0 L0 14Z',a)+path('M-48 -10 L-9 -154 H9 L48 -10 Q0 2 -48 -10',a)+path('M0 -154 H9 L48 -10 L0 -3Z','#e25538')+path('M-28 -84 H28 L36 -54 H-36Z',white));
  const arrow=path('M0 -24 H228 V-72 L334 0 L228 72 V24 H0Z',a);
  let scene='';
  if(id===12) scene=repeat(5,i=>group(`translate(${75+i*124} ${610-78*i})`,
    path('M0 0 L100 -42 H236 L136 0Z',i===4?a:l)+path('M0 0 H136 V600 H0Z',i%2?ink:b)+path('M136 0 L236 -42 V550 L136 600Z',ink)))+flag(654,275,172,a)+ball(831,470,180);
  if(id===13) scene=repeat(4,i=>path(`M-20 ${188+140*i} H248 L470 ${290+74*i} H600 L798 400`,'none',i%2?l:a,18)+dot(248,188+140*i,30,white)+dot(248,188+140*i,17,ink)+dot(470,290+74*i,20,white))+ball(812,400,201);
  if(id===14) scene=repeat(36,i=>{let x=180+i%4*95,y=159+Math.floor(i/4)*60;return dot(x,y,24,ink)+dot(x-3,y-4,21,i<8?a:i<24?l:white)})+ball(800,397,210);
  if(id===19) scene=repeat(3,i=>{let x=230+i*340,y=358-Math.abs(1-i)*38;return path(`M600 740 Q600 510 ${x} ${y}`,'none',i===1?white:l,19)+dot(x,y,24,a)+flag(x,y,165,a)})+ball(600,569,134);
  if(id===22) scene=path('M600 10 V800 M360 493 a240 157 0 1 0 480 0 a240 157 0 1 0 -480 0','none',l,9)+group('translate(142 247)',arrow)+group('translate(1058 247) rotate(180)',arrow.replace(a,white))+ball(600,488,154);
  if(id===23) scene=group('translate(600 400) rotate(-20)',repeat(2,i=>group('rotate('+i*180+')',path('M-465 5 Q-420 -268 209 -236 L185 -303 L398 -173 L173 -122 L207 -181 Q-316 -231 -465 5',i?a:white))))+ball(600,400,158);
  if(id===32) scene=group('translate(180 245)',repeat(14,i=>path(`M${i*34} 0 l-80 254`,'none',l,3))+repeat(9,i=>path(`M${-10*i} ${31*i} h442`,'none',l,3))+path('M-80 254 H360 L442 0','none',white,7)+path('M0 270 V0 H442 V270','none',white,17))+cone(263,574,.57)+cone(425,653,.93)+cone(977,470,.45)+ball(777,547,123);
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800">
    <defs><clipPath id="disc"><circle r="98"/></clipPath>
    <linearGradient id="sky" x2="0.3" y2="1"><stop stop-color="${ink}"/><stop offset="1" stop-color="${b}"/></linearGradient>
    <pattern id="dots" width="13" height="13" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="2.8" fill="${l}"/></pattern></defs>
    <rect width="1200" height="800" fill="url(#sky)"/>
    <g opacity=".28">${dot(899,195,340,b)+dot(899,195,294,'url(#dots)')}</g>
    ${repeat(2,i=>group(i?'translate(1200 0) scale(-1 1)':'translate(0 0)',
      '<g opacity=".14">'+path('M36 68 L205 100 L723 542 H316Z',l)+'</g>'+group('translate(43 57) rotate(12)',repeat(16,j=>dot(j%8*22,Math.floor(j/8)*21,7,white)))))}
    ${path('M0 230 Q600 548 1200 230 V800 H0Z',ink)}
    ${repeat(3,i=>path('M0 '+(257+i*20)+' q600 318 1200 0','none',b,9))}
    ${path('M0 450 L1200 391 V800 H0Z',b)}
    <g opacity=".32">${repeat(4,i=>path(`M${100+i*270} 450 l${i*150-300} 360 h180 L${208+i*270} 421Z`,ink))}</g>
    ${path('M-30 739 L1240 551 M80 820 L433 442','none',l,6)}
    ${scene}</svg>`;
  return Buffer.from(svg);
}
module.exports={plates,draw};

async function render(){
  const dir='images/articles/';
  const manifest='.editorial/optimized-images.json';
  const entries=JSON.parse(fs.readFileSync(manifest));
  const hash=buf=>crypto.createHash('sha256').update(buf).digest('hex');
  for(const plate of plates){
    const stem=dir+plate[1];
    const input=sharp(draw(plate),{density:144}).resize(1200,800);
    const png=await input.clone().png({compressionLevel:9}).toBuffer();
    const webp=await sharp(png).webp({quality:88,effort:6}).toBuffer();
    fs.writeFileSync(stem+'.png',png);
    fs.writeFileSync(stem+'.webp',webp);
    entries['/'+stem+'.png']={sourceSha256:hash(png),deliverySha256:hash(webp),width:1200,height:800,sourceBytes:png.length,deliveryBytes:webp.length};
    console.log(plate[0],stem,webp.length);
  }
  fs.writeFileSync(manifest,JSON.stringify(entries,null,2)+'\n');
}
if(require.main===module) render().catch(e=>{console.error(e);process.exitCode=1});

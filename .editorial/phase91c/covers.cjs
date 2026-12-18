const fs=require('fs'),sharp=require('../../.cloudflare/node_modules/sharp'),crypto=require('crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const manifest='.editorial/optimized-images.json',entries=JSON.parse(fs.readFileSync(manifest));
const shapes=[
  [6,3,2,1,11,3,2,6,13,2].map((g,i)=>'<rect x="'+(219+i*80)+'" y="'+(566-g*26)+'" width="52" height="'+g*26+'" rx="9" fill="'+(g===13?'#ffbf69':'#91ffdb')+'"/>').join('')+'<path d="M175 580H1030" stroke="#fff" stroke-width="8"/>',
  '<path d="M600 600V420L380 240M600 420L820 240M315 350V190H470M730 190H885V350" fill="none" stroke="#effaff" stroke-width="42"/><circle cx="600" cy="580" r="110" fill="#ffbe63"/><path d="M600 514l65 46-25 77h-80l-25-77Z" fill="#162c51"/>',
  [380,820].map((x,i)=>'<g transform="translate('+x+' 400)"><circle r="194" fill="#09253f" stroke="'+(i?'#ffc364':'#8ff5db')+'" stroke-width="18"/>'+Array.from({length:12},(_,k)=>'<path transform="rotate('+k*30+')" d="M0 -166v21" stroke="white" stroke-width="8"/>').join('')+'<path d="M0 -130V0L'+(i?'0 -90':'-78 -45')+'" stroke="#fff" stroke-width="22" fill="none"/><circle r="19" fill="#ffbf69"/></g>').join(''),
  '<path d="M410 244H274Q274 420 476 420M790 244H926Q926 420 724 420" fill="none" stroke="#ffe2a2" stroke-width="39"/><path d="M413 176H787Q785 440 636 482V550L750 590V628H450V590L564 550V482Q415 440 413 176" fill="#ffbf54"/><path d="M600 176H787Q785 440 636 482V550L750 590V628H600" fill="#fa9451"/><path d="M410 178H790" stroke="#fff1ba" stroke-width="28"/>'
];
(async()=>{for(const [i,scene] of shapes.entries()){
const name='/images/articles/'+['survival-gaps','title-fork','midnight-kickoff','cup-allocation'][i];
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="'+['#006459','#504895','#175f96','#096951'][i]+'"/><stop offset="1" stop-color="#081831"/></linearGradient></defs><rect width="1200" height="800" fill="url(#g)"/><g transform="rotate(-18 600 400)" fill="none" stroke="#ffffff" opacity=".14" stroke-width="7"><rect x="60" y="70" width="1080" height="660"/><path d="M600 70V730M60 215H208V585H60M1140 215H992V585H1140"/><circle cx="600" cy="400" r="150"/></g>'+scene+'</svg>';
const png=await sharp(Buffer.from(svg)).png().toBuffer(),webp=await sharp(png).webp({quality:90}).toBuffer();
fs.writeFileSync('.'+name+'.png',png);fs.writeFileSync('.'+name+'.webp',webp);
entries[name+'.png']={sourceSha256:hash(png),deliverySha256:hash(webp),width:1200,height:800,sourceBytes:png.length,deliveryBytes:webp.length};
}
fs.writeFileSync(manifest,JSON.stringify(entries,null,2)+'\n')})();

const phases = require('./phase-1-6-preservation.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto'),m=require('./content-model.cjs'),e=require('./consolidated-implementation-evidence.json');
const read=f=>fs.readFileSync(f,'utf8'),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
assert.equal(hash(e.beforeBody),e.beforeBodyHash);
assert.equal(m.articleContent[23],e.beforeBody.replace('<h2>Why the run-in has several boundaries</h2>',e.insertion+'<h2>Why the run-in has several boundaries</h2>')+e.revision);
assert.equal((e.insertion.match(/<p>/g)||[]).length,4);assert.equal((e.insertion.match(/<h3>/g)||[]).length,1);
const proposal=read('.editorial/ARTICLE_23_BUNDESLIGA_PROPOSAL.md');
const block=proposal.split('### Historical worked example: ')[1].split('\n## Metadata')[0].trim();
assert.deepEqual(block.split(/\r?\n\s*\r?\n/),[e.title,...e.paragraphs]);
assert(e.insertion.includes('0 + 3 = 3')&&e.insertion.includes('3 + 0 = 3')&&e.insertion.includes('6–5'));
for(const b of e.articlesBefore){const a=JSON.parse(JSON.stringify(m.articles.find(x=>x.id===b.id)));if(b.id===23){const expected={...b,updatedAt:'2026-10-17',sources:[...e.sources,...b.sources],wordCount:1050};assert.deepEqual(a,expected);}else for(const key of new Set([...Object.keys(a), ...Object.keys(b)])) phases.metadataField(b,a,key);}
for(const [id,h]of Object.entries(e.bodyHashesBefore))assert.equal(hash(m.articleContent[id]),id==='23'?e.afterBodyHash:id==='32'?phases.article32BodyDigest(h):h,'Body preservation '+id);
for (const file of ['articles/9.html', 'articles/21.html', 'articles/24.html']) {
    assert(phases.relatedCard(e.beforeTexts[file], 23).includes('4 min read'));
    phases.assertReadingTime(file, 23, 5);
}
for (const change of e.changes.filter(change => change.file === 'about.html' || change.after.includes('matches-heading'))) {
    assert(read(change.file).includes(change.after), 'Approved editorial copy in ' + change.file);
}
for (const href of ['/matches', '/standings', '/news']) {
    const intro = read('index.html').match(/<p>TV96 Live brings together football[\s\S]*?<\/p>/)?.[0] || '';
    assert(intro.includes('href="' + href + '"'), 'Home introduction links to ' + href);
}
phases.assertReadingTime('index.html', 23, 5, 'home-story');
for(const f of e.publicFiles)phases.assertFile(f,e.generatedFiles[f]?.after||e.beforeHashes[f]);
for(const[f,v]of Object.entries(e.sourceFiles))phases.assertFile(f,v.after);
const review=require('./p0-review.json');assert.equal(review.bodies[23].after,e.beforeBodyHash);assert.equal(review.followupRevision.bodies[23].after,e.afterBodyHash);
assert.equal(m.getArticleReadingTime(m.articles.find(a=>a.id===23)),'5 min read');
// Reconstruct prior generated discovery output from preserved source, without writing it.
const vm=require('node:vm'),context=vm.createContext({});
vm.runInContext(e.beforeTexts['.editorial/news-data.js']+'\n'+e.beforeTexts['.editorial/article-content.js']+'\nglobalThis.old={articles,articleContent,'+m.helpers.join(',')+'};',context);
const old=context.old;
for(const a of old.getPublishedArticles())a.wordCount=old.articleContent[a.id].replace(/<[^>]*>/g,' ').replace(/&[^;]+;/g,' ').trim().split(/\s+/).length;
const delivery=a=>a.image?a.image.replace(/\.png$/,'.webp'):a.image;
const priorMetadata='// Generated published-only metadata. Edit .editorial/news-data.js and regenerate.\nconst articles = '+JSON.stringify(old.getPublishedArticles().map(({imageCandidate,imageReviewRequired,sourceReviewRequired,imageType,rightsStatus,brandingReview,...a})=>({...a,image:delivery(a)})),null,4)+';\n\n'+m.helpers.map(n=>old[n].toString()).join('\n\n')+'\n';
assert.equal(hash(priorMetadata),e.beforeHashes['news-data.js'],'Only Article 23 generated metadata changes');
const news = read('news.html');
assert(news.includes('href="/articles/23"') && news.includes('16 articles'));
const sitemap = read('sitemap.xml');
assert(sitemap.includes('<loc>https://www.tv96live.org/articles/23</loc><lastmod>2026-10-17</lastmod>'));
assert(read('articles/23.html').includes(e.insertion));assert(read('articles/23.html').includes('"dateModified":"2026-10-17"'));
console.log('PASS: exact approved Article 23/Home/About; 1050 words, 4-to-5 minutes; historical records and all unrelated public files preserved.');

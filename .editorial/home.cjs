const model=require('./content-model.cjs'),all=model.getPublishedArticles(),get=id=>all.find(a=>a.id===id);
const escape = model.escapeArticleText;
const leagues=[['PL','Premier League'],['PD','La Liga'],['SA','Serie A'],['BL1','Bundesliga'],['FL1','Ligue 1'],['CL','Champions League']];
const icon=name=>'<i data-lucide="'+name+'" aria-hidden="true"></i>';
const go=(href,text)=>'<a class="go" href="'+href+'">'+text+icon('arrow-right')+'</a>';
const title={33:'How many points keep a club in the Premier League?',34:'Same results, different champions',35:'When does tomorrow’s match start in East Africa?',36:'When the FA Cup winner is already in Europe',12:'How to read the table when games played differ',13:'How Liverpool and Real Betis qualified from fifth',19:'How Brighton reached Europe from eighth',32:'JJ Gabriel’s exit request at Manchester United',10:'What Atlético’s refusal meant for Arsenal',14:'How the Champions League format works',9:'What a European draw really tells you',22:'How the Serie A title play-off works',21:'How La Liga separates teams level on points'};
const pic=(id)=>'<img '+(id===36?'fetchpriority="high"':'loading="lazy" decoding="async"')+' src="'+get(id).image.replace('.png','.webp')+'" width="1200" height="800" alt="">';
const kicker=id=>'<span class="kicker">'+escape(get(id).category)+'</span>';
const meta=id=>'<span class="byline">'+model.formatArticleDate(get(id).publishedAt)+' · '+model.getArticleReadingTime(get(id))+'</span>';
const story=(id,cls='tile')=>'<a href="/articles/'+id+'" class="story '+cls+'">'+pic(id)+'<div>'+kicker(id)+'<h3>'+escape(title[id]||get(id).title)+'</h3>'+meta(id)+'</div></a>';
const arch=()=>'<section class="old"><div class="pair"><h2>News archive</h2>'+go('/news?category=Archived%20Reports','All reports')+'</div><div class="archive">'+[32,10].map(id=>'<a href="/articles/'+id+'">'+meta(id)+'<h3>'+title[id]+'</h3></a>').join('')+'</div></section>';
const end=()=>`<section class="end" id="about"><div class="pair"><h2>Explore TV96 Live</h2>${go('/about','About us')}</div><p>Independent football guides, original analysis and dated reporting.</p>
<details><summary>Browse all ${all.length} articles ${icon('chevron-down')}</summary><div>${all.slice().reverse().map(a=>'<a href="/articles/'+a.id+'">'+escape(a.title)+'</a>').join('')}</div></details></section>`;

module.exports = () => `
<main class="design hybrid">
<div class="quick"><a href="/standings">${icon('bar-chart-3')}Standings</a><nav aria-label="Competition tables">${leagues.map(([code,n])=>'<a href="/standings?league='+code+'">'+n+'</a>').join('')}</nav></div>
<div class="front">
<section class="board panel" id="matches">
<div class="barx"><h1>Match centre</h1>${go('/matches','Fixtures')}</div>
<p class="maintenance-note">Fixtures, live scores and league tables are paused for planned maintenance. <a href="#matches">Official competition links</a></p>
<div class="maintenance-note"><h2>Official competition sites</h2><p>Find current schedules and results directly from each competition.</p><p><a href="https://www.premierleague.com/en/fixtures">Premier League</a> &middot; <a href="https://www.uefa.com/uefachampionsleague/fixtures-results/">Champions League</a> &middot; <a href="https://www.laliga.com/en-GB">La Liga</a> &middot; <a href="https://en.legaseriea.it/serie-a/standings?lang=en">Serie A</a> &middot; <a href="https://www.bundesliga.com/en/bundesliga/table">Bundesliga</a> &middot; <a href="https://ligue1.com/">Ligue 1</a></p></div>
<template data-live-football>
<div class="dates" role="group" aria-label="Fixture day">
<button data-day="shalay" aria-pressed="false">Yesterday</button>
<button data-day="maanta" aria-pressed="true">Today</button>
<button data-day="berri" aria-pressed="false">Tomorrow</button>
</div>
<div class="barx livebar">
<span class="preview">East Africa Time · EAT</span>
<button data-live class="livebtn" aria-pressed="false">Live only</button>
</div>
<span id="live-count" hidden></span>
<div class="preview" id="matches-updated" role="status"></div>
<button class="retryx" id="retry-matches" hidden>Retry fixtures</button>
<div id="matches-container" aria-busy="true"></div>
<div class="linkline"><button data-more aria-controls="matches-container" hidden>Show all fixtures</button></div>
</template>
</section>
<section id="recaps" hidden aria-labelledby="recap-title" aria-roledescription="carousel">
  <div class="recap-head">
    <h2 id="recap-title">Latest Match Highlights</h2>
    <button type="button" aria-label="Previous highlights" aria-controls="recap-cards">‹</button>
    <button type="button" aria-label="Next highlights" aria-controls="recap-cards">›</button>
  </div>
  <div class="recap-tabs" role="group" aria-label="Filter highlights by competition"></div>
  <ul id="recap-cards" tabindex="0" aria-label="Official match highlights"></ul>
  <div class="recap-note"><span>Official publisher links · Availability varies by region</span><span class="recap-count" role="status"></span></div>
</section>
<section class="cover" id="news">
<a href="/articles/36" class="leadx">
${pic(36)}<div class="covercopy">
<span class="kicker">FA Cup &nbsp; / &nbsp; Original analysis</span>
<h2>One cup final, three European places at stake</h2>
<p>Two Manchester derbies, two 2–1 scorelines. Why the second final meant so much more to Chelsea and Newcastle.</p>
<div class="barx"><span>Read the story ${icon('arrow-right')}</span>${meta(36)}</div>
</div></a></section>
</div>
<section class="editors"><div class="pair"><h2>More to explore</h2>${go('/news?category=Original%20Research','All research')}</div>
<div class="trio">${[33,35,34].map(i=>story(i)).join('')}</div></section>
<div class="bottomx"><section id="latest"><div class="pair"><h2>Latest analysis</h2>${go('/news','All stories')}</div>
${[19,12,13].map(i=>story(i,'rowstory')).join('')}</section>
<div>${arch()}<div class="guide"><h2>League guides</h2><div>${[21,22,23,24].map((id,i)=>'<a href="/articles/'+id+'">'+['La Liga','Serie A','Bundesliga','Ligue 1'][i]+icon('arrow-up-right')+'</a>').join('')}</div></div></div></div>
${end()}</main>
`;

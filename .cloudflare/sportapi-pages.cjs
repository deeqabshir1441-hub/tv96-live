const assert = require('node:assert/strict');

// Used for isolated SportAPI packages. Keep editorial cards static on these pages.
module.exports = function prepareDataPage(file, source) {
    let templates = 0;
    const html = source
        .replace(/<template data-live-football>([\s\S]*?)<\/template>/g, (_, content) => {
            templates++;
            return content;
        })
        .replace(/<div class="(?:social-icons|sidebar-widget social-promo)">[\s\S]*?<\/div>/g, '')
        .replace(/<div class="footer-col social-col">[\s\S]*?<\/div>\s*<\/div>/g, '')
        .replace(/<p class="maintenance-note">Fixtures,[^\n]*?<\/p>/g, '')
        .replace(/<p>Fixtures, live scores and league tables are paused[^\n]*?<\/p>/g, '')
        .replace(/Live football data is paused for maintenance\./g, 'Scores may be delayed.')
        .replace(/ during planned maintenance/g, '')
        .replace(/<p>Football data provided by the Football-Data\.org API<\/p>/gi,
            '<p>Scores and tables can be delayed. Check the last update time.</p>')
        .replace(/<script src="news-data\.js"><\/script>/g, '')
        .replace(/    function updateNews\(\) \{[\s\S]*?\n    \}/, '')
        .replace(/^\s*updateNews\(\);/m, '')
        .replace(/explanation = provider === "sportapi" \? [^\n]+\n\s*: "Supplied by football-data\.org\.[^"]*";/,
            'explanation = "Provider standings may be delayed.";');
    assert.equal(templates, 2, file);
    assert(!/football-data\.org|synthetic sportapi|renderHomeFeatured|news-data\.js|api-sports\.io|flagcdn\.com|youtube\.com|facebook\.com|tiktok\.com|watch-live|streams\.js|match-ids|\.m3u8|<iframe|<video|<embed|free-highlights/i.test(html),
        'Unexpected provider, social or media reference in ' + file);
    return html;
};

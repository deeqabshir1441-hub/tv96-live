// Local production-style static checks, not a replacement Vercel runtime.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const articleRedirect = require('../api/article-redirect.js').default;
const exclusions = fs.readFileSync(path.join(root, '.vercelignore'), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
module.exports = function serve(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { res.statusCode = 400; return res.end('Bad request'); }
    const file = pathname.slice(1);
    const excluded = exclusions.some(rule => file === rule.replace(/\/$/, '') || file.startsWith(rule));
    function missing() {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(fs.readFileSync(path.join(root, '404.html')));
    }
    if (excluded || file.split('/').some(part => part.startsWith('.'))) return missing();
    if (config.trailingSlash === false && pathname.length > 1 && pathname.endsWith('/')) {
        res.writeHead(308, { Location: pathname.replace(/\/+$/, '') + url.search });
        return res.end();
    }
    const redirect = (config.redirects || []).find(rule => rule.source === pathname);
    if (redirect) {
        res.writeHead(redirect.permanent ? 308 : 307, { Location: redirect.destination + url.search });
        return res.end();
    }
    const destination = config.rewrites.find(rule => rule.source === pathname)?.destination || pathname;
    const target = new URL(destination, url.origin);
    if (target.pathname === '/api/article-redirect') {
        req.query = Object.create(null);
        for (const key of ['id', 'retiredId']) {
            const values = target.searchParams.has(key) ? target.searchParams.getAll(key) : url.searchParams.getAll(key);
            req.query[key] = values.length === 1 ? values[0] : values.length ? values : undefined;
        }
        res.status = code => { res.statusCode = code; return res; };
        return articleRedirect(req, res);
    }
    const relative = destination.slice(1) || 'index.html';
    const resolved = path.resolve(root, relative);
    if (!resolved.startsWith(root + path.sep) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return missing();
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.xml': 'application/xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
    res.setHeader('Content-Type', (mime[path.extname(resolved)] || 'text/plain') + '; charset=utf-8');
    for (const rule of config.headers.filter(rule => rule.source === pathname)) {
        for (const header of rule.headers) res.setHeader(header.key, header.value);
    }
    res.end(fs.readFileSync(resolved));
};

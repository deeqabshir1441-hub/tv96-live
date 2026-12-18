// This map is maintained by .editorial/generate-static.cjs.
// BEGIN LEGACY ARTICLES
const destinations = {
    "3": "/articles/3",
    "8": "/articles/10",
    "9": "/articles/9",
    "10": "/articles/10",
    "12": "/articles/12",
    "13": "/articles/13",
    "14": "/articles/14",
    "15": "/articles/15",
    "16": "/articles/16",
    "17": "/articles/17",
    "18": "/articles/18",
    "19": "/articles/19",
    "20": "/articles/12",
    "21": "/articles/21",
    "22": "/articles/22",
    "23": "/articles/23",
    "24": "/articles/24",
    "25": "/articles/14",
    "32": "/articles/32",
    "33": "/articles/33",
    "34": "/articles/34",
    "35": "/articles/35",
    "36": "/articles/36"
};
// END LEGACY ARTICLES

export default function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return res.status(405).end();
    }

    const id = req.query.retiredId ?? req.query.id;
    if (typeof id === 'string' && Object.hasOwn(destinations, id)) {
        res.setHeader('Location', destinations[id]);
        return res.status(308).end();
    }

    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(404).end(req.method === 'HEAD' ? '' :
        '<!doctype html><html lang="en"><title>Article not found | TV96 Live</title><h1>Article not found</h1><p><a href="/news">Browse football news and guides</a></p></html>');
}

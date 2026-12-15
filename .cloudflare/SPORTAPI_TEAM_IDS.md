# SportAPI featured clubs, 2026/27

Verified on 14 December 2026 through [SportAPI public football coverage](https://sportapi.ai/coverage). In a signed-out Chrome profile, select the country, competition and Standings tab. The page stays at /coverage. The paths below identify the public responses loaded by that page. No API key or account was used.

All four tables returned success=true, season=2026/27, format=league, stage=null and no groups. The competition numbers are league.id. Each line records the position and team.name, team.slug and team.id from the same data row. Positions are dated evidence only. The filter checks league and team IDs, never table rank, name or slug.

| Country and competition | Standings response | Rows | Position | Owner slot | SportAPI name | Slug | Team ID |
|---|---|---:|---:|---|---|---|---:|
| Spain / Spanish La Liga | /data/standings/1 | 20 | 2 | PD:Real Madrid | Real Madrid | real-madrid | 114 |
| Spain / Spanish La Liga | /data/standings/1 | 20 | 1 | PD:Barcelona | Barcelona | barcelona | 120 |
| Spain / Spanish La Liga | /data/standings/1 | 20 | 3 | PD:Atlético Madrid | Atletico Madrid | atletico-madrid | 5 |
| Italy / Italian Serie A | /data/standings/3 | 20 | 3 | SA:AC Milan | AC Milan | milan | 26 |
| Italy / Italian Serie A | /data/standings/3 | 20 | 2 | SA:Inter | Inter Milan | inter-milan | 135 |
| Italy / Italian Serie A | /data/standings/3 | 20 | 7 | SA:Juventus | Juventus | juventus | 23 |
| Italy / Italian Serie A | /data/standings/3 | 20 | 9 | SA:Napoli | Napoli | napoli | 130 |
| Italy / Italian Serie A | /data/standings/3 | 20 | 4 | SA:Roma | Roma | roma | 133 |
| Germany / German Bundesliga | /data/standings/2 | 18 | 4 | BL1:Bayern Munich | Bayern Munich | bayern-munich | 16 |
| Germany / German Bundesliga | /data/standings/2 | 18 | 1 | BL1:Borussia Dortmund | Borussia Dortmund | borussia-dortmund | 12 |
| France / French Ligue 1 | /data/standings/9 | 18 | 1 | FL1:PSG | PSG | paris-st-germain | 196 |

The Ligue 1 table separately lists Paris FC as 297. No mappings remain unresolved. Public standings do not establish commercial permission, caching permission or authenticated fixture parity.

## Fixture-only competitions, 15 December 2026

The signed-out [SportAPI coverage browser](https://sportapi.ai/coverage) returned the IDs below in /data/leagues. All eight records had format=cup and has_fixtures=true. The public counts below are catalog totals at review time, not season totals. The Free tier includes all endpoints, leagues and cups according to [SportAPI pricing](https://sportapi.ai/pricing). [GET /api/fixtures/date/{date}](https://sportapi.ai/docs) remains the sole fixture source. No authenticated cup samples were requested.

| Catalog country | SportAPI competition | ID | Catalog fixtures | Dated example in public competition detail |
|---|---|---:|---:|---|
| England | FA Cup | 58 | 1710 | 2027-01-08 |
| England | English League Cup | 25 | 180 | 2026-12-15 |
| Spain | Spanish Copa Del Rey | 32 | 257 | 2026-12-15 |
| Italy | Coppa Italia | 30 | 80 | 2026-12-15 |
| Germany | German DFB Pokal | 31 | 119 | 2026-12-02 |
| France | Coupe de France | 28 | 372 | 2026-12-18 |
| Europe | UEFA Europa League | 22 | 427 | 2026-12-10 |
| Europe | UEFA Conference League | 23 | 659 | 2026-12-17 |

Each /data/leagues/{id} Fixtures tab supplied recent or upcoming matches. For each domestic competition the Teams list confirmed the featured IDs against the home league. England uses a proposed six-club cup shortlist. The 2026/27 /data/standings/24 table and both English cup lists confirm Arsenal 311, Chelsea 322, Liverpool 312, Manchester City 324, Manchester United 350 and Tottenham Hotspur 313. All Premier League fixtures remain eligible in league play. Other domestic cups use the eleven slots above, restricted by country.

Both European competitions retain all matches. Within each match status group, the 17 featured clubs rank first alongside regular fixtures. Other participants from the five top flights rank next. The remaining European matches follow. The second group is the intersection of the public 2026/27 standings for IDs 22 and 23 with 24, 1, 3, 2 and 9, excluding the featured IDs.

- England includes Brighton 361, Bournemouth 370, Sunderland 363 and Crystal Palace 342.
- Spain includes Real Sociedad 284, Celta Vigo 119 and Getafe 116.
- Italy includes Atalanta 127.
- Germany includes Bayer Leverkusen 9, Freiburg 121 and Hoffenheim 13.
- France includes Marseille 59, Lyon 195, Monaco 63 and Rennes 298.

Review season-specific mappings each season. These IDs are fixture filters and ordering metadata only. They do not register any new standings routes. The expanded fixture feed uses a new edge cache key. Each older date entry refreshes on first demand without its old ETag so a 304 cannot preserve pre-expansion exclusions. Valid cup snapshots, standings and quota records remain in place.

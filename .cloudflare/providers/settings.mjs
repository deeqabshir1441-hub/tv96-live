import { footballDataAdapter } from './football-data.mjs';
import { apiFootballMockAdapter } from './api-football-mock.mjs';

function budget(value, fallback, max) {
    if (value === undefined) return fallback;
    const text = String(value);
    if (!/^[1-9]\d*$/.test(text) || Number(text) > max) return null;
    return Number(text);
}

export function providerSettings(env, allowMock = false) {
    // Existing local/staging callers predate explicit selection. A named mode must match exactly.
    const provider = env.FOOTBALL_PROVIDER ?? (env.FOOTBALL_PROVIDER_MODE === undefined ? 'football-data' : null);
    const mock = provider === 'api-football-mock';
    if (mock ? !allowMock : provider !== 'football-data' || (typeof env.FOOTBALL_DATA_TOKEN !== 'string' || !env.FOOTBALL_DATA_TOKEN.trim())) return null;
    // One account scope per provider per deployment namespace. Token changes do not rename it.
    if (env.FOOTBALL_PROVIDER_ACCOUNT !== undefined && env.FOOTBALL_PROVIDER_ACCOUNT !== 'default') return null;
    const scope = 'default';
    const minuteCeiling = 8;
    const dailyCeiling = mock ? 100 : minuteCeiling * 1440;
    const minuteBudget = budget(env.FOOTBALL_ROLLING_LIMIT, minuteCeiling, minuteCeiling);
    const dailyBudget = budget(env.FOOTBALL_DAILY_LIMIT, mock ? dailyCeiling : undefined, dailyCeiling);
    if (minuteBudget === null || dailyBudget === null) return null;
    const season = env.FOOTBALL_MOCK_SEASON;
    if (mock && (typeof season !== 'string' || !/^20\d\d$/.test(season))) return null;
    return {
        provider, scope, minuteBudget, dailyBudget,
        snapshotVersion: provider + ':' + scope + ':v1' + (mock ? ':' + season : ''),
        objectName: mock ? 'api-football-mock:default' : 'football-data',
        adapter: mock ? apiFootballMockAdapter(season) : footballDataAdapter(env.FOOTBALL_DATA_TOKEN)
    };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import production, { FootballProvider, applyHandover } from './sportapi-production.mjs';
import { SportApiCoordinator } from './sportapi-coordinator.mjs';

test('production requires exclusive ownership, correct object, live mode and a key', async () => {
    const env = { SPORTAPI_QUOTA_OWNER: 'tv96-live-production', FOOTBALL_PROVIDER: 'sportapi',
        SPORTAPI_DEC14_CHECKS: '0', FOOTBALL_PROVIDER_MODE: 'live', SPORTAPI_KEY: 'synthetic-placeholder' };
    for (const override of [{ SPORTAPI_DEC14_CHECKS: '7' }, { SPORTAPI_QUOTA_OWNER: 'tv96-live-staging' }, { SPORTAPI_KEY: '' },
        { FOOTBALL_PROVIDER_MODE: 'maintenance' }, { FOOTBALL_PROVIDER: 'football-data' }]) {
        const settings = { ...env, ...override };
        const r = await production.fetch(new Request('https://www.tv96live.org/api/matches'), settings, {});
        assert.equal(r.status, 503);
        assert.equal(new FootballProvider({ id: { name: 'sportapi:default' } }, settings).coordinator, undefined);
    }
    assert.equal(new FootballProvider({ id: { name: 'football-data' } }, env).coordinator, undefined);
});

test('production handover floors survive reloads and expire on UTC boundaries', () => {
    const storage = { kv: Object.assign(new Map(), { put: Map.prototype.set }), transactionSync: fn => fn() };
    let now = Date.parse('2026-12-14T15:00:00Z');
    const load = () => {
        const c = new SportApiCoordinator(storage, { objectName: 'sportapi:default', now: () => now,
            respond: () => assert.fail('Unexpected transport') });
        applyHandover(c);
        assert.deepEqual([c.minuteBudget,c.dailyBudget,c.monthlyBudget], [8,200,6000]);
        return c;
    };
    const count = (c, key) => c.kv.get(c.quotaPrefix + key + '-attempts').count;
    let c = load();
    assert.equal(count(c,'daily'), 19);
    assert.equal(count(c,'monthly'), 19);
    assert.equal(c.reserve({}), null);
    c = load();
    assert.equal(count(c,'monthly'), 20);
    now = Date.parse('2026-12-15T00:00:00Z');
    c = load();
    assert.equal(c.reserve({}), null);
    assert.equal(count(c,'daily'), 1);
    assert.equal(count(c,'monthly'), 21);
    c.reconcile(new Headers({ 'x-ratelimit-month-remaining': '1000' }));
    assert.equal(load().reserve({}).status, 429);
    now = Date.parse('2027-01-01T00:00:00Z');
    c = load();
    assert.equal(c.reserve({}), null);
    assert.equal(count(c,'monthly'), 1);
});

test('extra approved live checks raise both December handover floors only once', () => {
    for (let extra = 0; extra <= 6; extra++) {
        const storage = { kv: Object.assign(new Map(), { put: Map.prototype.set }), transactionSync: fn => fn() };
        const c = new SportApiCoordinator(storage, { objectName: 'sportapi:default',
            now: () => Date.parse('2026-12-14T20:30:00Z'), respond: () => assert.fail('Unexpected transport') });
        applyHandover(c, extra);
        applyHandover(c, extra);
        for (const period of ['daily', 'monthly'])
            assert.equal(c.kv.get(c.quotaPrefix + period + '-attempts').count, 19 + extra);
    }
});

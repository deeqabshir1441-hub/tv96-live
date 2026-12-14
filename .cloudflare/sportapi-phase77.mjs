import { SportApiCoordinator } from './sportapi-coordinator.mjs';
import { unavailable } from './provider-coordinator.mjs';
import { verifiedTeamIds, leagues } from './providers/sportapi.mjs';

const journal = 'sportapi:phase-7.7:verification';
const cap = 20;
const scope = new Map(Object.entries(leagues).map(([code,id]) => ['/standings/' + id,code]));

// The phase journal survives UTC resets, configuration changes and object restarts.
// One observed window only. Cache hits are still allowed after the window closes.
export class VerificationCoordinator extends SportApiCoordinator {
    queue = Promise.resolve();

    report() {
        const state = this.kv.get(journal) ?? { attempts: 0, samples: [] };
        return { ...state, cap, daily: this.kv.get(this.quotaPrefix + 'daily-attempts'),
            monthly: this.kv.get(this.quotaPrefix + 'monthly-attempts') };
    }

    close(reason) {
        const state = this.kv.get(journal) ?? { attempts: 0, samples: [] };
        state.closed ??= reason;
        this.kv.put(journal,state);
    }

    async attempt(path, init) {
        init.signal.throwIfAborted();
        const state = this.kv.get(journal) ?? { attempts: 0, samples: [] };
        if (state.closed || state.attempts >= cap || state.inFlight ||
            state.samples.some(s => s.path === path) ||
            (state.started && this.now() - state.started >= 15 * 60000)) {
            throw unavailable(503, this.now() + 3600000);
        }
        const denied = this.reserve({ fixtures:path.startsWith('/fixtures/') });
        if (denied) throw denied;
        state.started ??= this.now();
        state.attempts++;
        state.inFlight = path;
        this.kv.put(journal,state);
        await this.storage.sync();
        init.signal.throwIfAborted();
        const response = await this.respond(path,{...init,redirect:'manual'});
        const read = header => {
            const value = response.headers.get('x-ratelimit-' + header);
            return /^\d{1,12}$/.test(value) ? Number(value) : null;
        };
        const sample = { path, http:response.status, remaining:read('remaining'),
            monthly:read('month-remaining'), conditional:Boolean(init.headers?.['If-None-Match']) };
        state.samples.push(sample);
        this.kv.put(journal,state);
        if (response.status !== 200 && response.status !== 304) {
            this.close('upstream HTTP ' + response.status);
        } else if (read('limit') !== 1000 || read('month-limit') !== 7000 ||
            sample.remaining === null || sample.monthly === null ||
            sample.remaining !== 1000 - this.report().daily.count ||
            sample.monthly !== 7000 - this.report().monthly.count) {
            this.reconcile(response.headers);
            this.close('quota discrepancy');
            await response.body?.cancel().catch(() => {});
            throw unavailable(429,this.now()+3600000);
        }
        return response;
    }

    // A second resource may not start until the first response has passed validation.
    refreshSlice(request,path,normalize,date,key,previous) {
        const run = async () => {
            const before = this.report();
            if (before.closed) return { failure:unavailable(503,this.now()+3600000),snapshot:previous?.snapshot };
            try {
                const record = await super.refreshSlice(request,path,body => {
                    const data = normalize(body);
                    if (date && data.some(f => f.state === 'unknown')) throw Error('Unknown match status');
                    if (!date) {
                        const code = scope.get(path);
                        const ids = new Set(data.table.map(r => r.teamId));
                        for (const [slot,id] of Object.entries(verifiedTeamIds)) {
                            if (slot.startsWith(code + ':') && !ids.has(id)) throw Error('Featured club absent');
                        }
                    }
                    return data;
                },date,key,previous);
                if (record.failure) this.close('request, quota or schema failure');
                else {
                    const state = this.kv.get(journal);
                    const sample = state.samples.at(-1);
                    const data = record.snapshot.data;
                    if (date) {
                        sample.matches = data.map(f => [f.id,f.code,f.home.id,f.away.id,f.kickoff,f.state]);
                    } else {
                        sample.rows = data.table.length;
                        sample.season = data.season.label;
                    }
                    delete state.inFlight;
                    if (state.samples.length >= 10) state.closed = 'complete';
                    this.kv.put(journal,state);
                }
                return record;
            } catch (error) {
                this.close('verification exception');
                throw error;
            }
        };
        const task = this.queue.then(run);
        this.queue = task.catch(() => {});
        return task;
    }
}

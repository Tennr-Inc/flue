import { afterEach, describe, expect, it } from 'vitest';
import type { FlueEvent, FlueEventContext } from '../types.ts';
import {
	dispatchGlobalEvent,
	drainGlobalEventDeliveries,
	observe,
	withEventDeliveryScope,
} from './events.ts';

const event = { type: 'log', level: 'info', message: 'probe' } as unknown as FlueEvent;
const ctx = { id: 'probe', agentName: 'Probe', env: {} } as unknown as FlueEventContext;

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A subscriber whose deliveries stay pending until released, one per dispatch. */
function heldSubscriber() {
	const releases: (() => void)[] = [];
	const stop = observe(
		() =>
			new Promise<void>((resolve) => {
				releases.push(resolve);
			}),
	);
	const releaseAll = () => {
		for (const release of releases.splice(0)) release();
	};
	cleanups.push(stop, releaseAll);
	return { releases, releaseAll };
}

function tracked(promise: Promise<unknown>): () => boolean {
	let done = false;
	void promise.then(() => {
		done = true;
	});
	return () => done;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('drainGlobalEventDeliveries', () => {
	it('waits for every delivery in the isolate outside a scope', async () => {
		const { releases } = heldSubscriber();
		withEventDeliveryScope(() => dispatchGlobalEvent(event, ctx));
		dispatchGlobalEvent(event, ctx);

		const drained = tracked(drainGlobalEventDeliveries());
		await tick();
		expect(drained()).toBe(false);

		releases[0]?.();
		await tick();
		expect(drained()).toBe(false);

		releases[1]?.();
		await tick();
		expect(drained()).toBe(true);
	});

	it("waits only for its own scope's deliveries, including ones emitted after an await", async () => {
		const { releases } = heldSubscriber();

		// Another invocation's delivery, still pending throughout.
		withEventDeliveryScope(() => dispatchGlobalEvent(event, ctx));

		const drained = await withEventDeliveryScope(async () => {
			await tick();
			dispatchGlobalEvent(event, ctx);
			return tracked(drainGlobalEventDeliveries());
		});
		await tick();
		expect([releases.length, drained()]).toEqual([2, false]);

		releases[1]?.();
		await tick();
		expect(drained()).toBe(true);
	});

	it('resolves at once when its scope emitted nothing', async () => {
		heldSubscriber();
		dispatchGlobalEvent(event, ctx);
		const drained = withEventDeliveryScope(() => tracked(drainGlobalEventDeliveries()));
		await tick();
		expect(drained()).toBe(true);
	});
});

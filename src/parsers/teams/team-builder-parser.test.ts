import { describe, expect, it } from 'vitest';

import { calculateCP } from '../../computations/best-iv-spread-calculator';
import {
	assertWeighted,
	moveAbbreviation,
	opponentWeights,
	pickBestIvs,
} from './team-builder-parser';

describe('moveAbbreviation', () => {
	it('prefers PvPoke explicit abbreviations', () => {
		expect(moveAbbreviation({ moveId: 'ACID', abbreviation: 'Ac' })).toBe('Ac');
	});

	it('falls back to the initials of each word', () => {
		expect(moveAbbreviation({ moveId: 'SHADOW_BALL' })).toBe('SB');
	});
});

describe('opponentWeights', () => {
	it('keeps the ones that do not count for one, by the id of the rankings', () => {
		expect(
			opponentWeights(
				[
					{ speciesId: 'azumarill', weight: 40 },
					{ speciesId: 'abomasnow_shadow', weight: 1 },
					{ speciesId: 'accelgor' },
					{ speciesId: 'gourgeist_small', weight: 0 },
					{ speciesId: 'lanturnw', weight: 4 },
				],
				(id) => (id === 'lanturnw' ? 'lanturn' : id)
			)
		).toEqual({ azumarill: 40, gourgeist_small: 0, lanturn: 4 });
	});

	it('takes the highest of the ones that share an id', () => {
		const idOf = () => 'lanturn';
		expect(
			opponentWeights(
				[
					{ speciesId: 'lanturn', weight: 1 },
					{ speciesId: 'lanturnw', weight: 0 },
				],
				idOf
			)
		).toEqual({});
	});
});

describe('assertWeighted', () => {
	it('lets weights through', () => {
		const weights = { azumarill: 40, gourgeist_small: 0 };
		expect(assertWeighted('great', weights)).toBe(weights);
	});

	it('fails when nobody counts for more than the rest', () => {
		expect(() => assertWeighted('great', {})).toThrow(/great/);
		expect(() => assertWeighted('great', { gourgeist_small: 0 })).toThrow();
	});
});

describe('pickBestIvs', () => {
	const azumarill = { atk: 112, def: 152, hp: 225 };

	it('takes the only tied pattern and puts it at the highest level that fits the cap', () => {
		const [level, atk, def, hp] = pickBestIvs(
			[{ A: 0, D: 15, S: 15 }],
			azumarill,
			1500
		)!;
		expect([atk, def, hp]).toEqual([0, 15, 15]);
		const cp = (l: number) =>
			calculateCP(
				azumarill.atk,
				0,
				azumarill.def,
				15,
				azumarill.hp,
				15,
				(l - 1) * 2
			);
		expect(cp(level)).toBeLessThanOrEqual(1500);
		expect(cp(level + 0.5)).toBeGreaterThan(1500);
	});

	it('breaks ties toward the highest numbers: Attack first, then Defense, then HP', () => {
		expect(
			pickBestIvs(
				[
					{ A: 14, D: 15, S: 15 },
					{ A: 15, D: 13, S: 15 },
					{ A: 15, D: 14, S: 12 },
					{ A: 15, D: 14, S: 14 },
				],
				azumarill,
				Number.MAX_VALUE
			)!.slice(1)
		).toEqual([15, 14, 14]);
	});

	it('uses level 50 when the cap does not bind', () => {
		expect(
			pickBestIvs([{ A: 15, D: 15, S: 15 }], azumarill, Number.MAX_VALUE)
		).toEqual([50, 15, 15, 15]);
	});

	it('has nothing to pick when the cap admits no spread', () => {
		expect(pickBestIvs([], azumarill, 1500)).toBeUndefined();
		expect(
			pickBestIvs([{ A: 0, D: 0, S: 0 }], { atk: 400, def: 400, hp: 400 }, 100)
		).toBeUndefined();
	});
});

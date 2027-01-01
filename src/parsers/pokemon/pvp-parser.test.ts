import { describe, expect, it } from 'vitest';

import {
	BLACKLISTED_PVP_FORMAT,
	getActiveLeagueDefinitions,
	LeagueDefinitions,
} from './config/pokemon-config';
import { validatePvPokeFormats } from './pvp-parser';

describe('PvPoke ranking formats', () => {
	it('configures every current non-blacklisted format', () => {
		const configuredFormats = new Set(
			Object.values(LeagueDefinitions).map(({ format }) => format)
		);
		const currentFormats = [
			'all',
			'catch',
			'cauldron',
			'chrysalis',
			'classic',
			'colormega',
			'copadiluvio',
			'coupedusillage',
			'fantasy',
			'fighting',
			'gymbreakers',
			'halloweenmega',
			'holiday',
			'laic2027',
			'ligaultra',
			'little',
			'mega',
			'premier',
			'remix',
			'retro',
			'spectral',
			'tsuki',
			'willpower',
		];

		for (const format of currentFormats) {
			if (!BLACKLISTED_PVP_FORMAT.test(format)) {
				expect(configuredFormats.has(format)).toBe(true);
			}
		}
	});

	it('fails when a new non-blacklisted format is listed', () => {
		expect(() =>
			validatePvPokeFormats([
				{ title: 'New Cup', cup: 'newcup', cp: 1500, showFormat: true },
			])
		).toThrow('unconfigured ranking format');
	});

	it('ignores blacklisted formats', () => {
		expect(() =>
			validatePvPokeFormats([
				{ title: 'LAIC', cup: 'laic2027', cp: 1500, showFormat: true },
				{
					title: 'Battle Frontier (Spectral)',
					cup: 'spectral',
					cp: 1500,
					showFormat: true,
				},
				{
					title: 'Battle Frontier (Cauldron)',
					cup: 'cauldron',
					cp: 2500,
					showFormat: true,
				},
				{
					title: 'Gymbreakers',
					cup: 'gymbreakers',
					cp: 1500,
					showFormat: true,
				},
				{
					title: 'Devon Fable Cup',
					cup: 'fable',
					cp: 1500,
					showFormat: true,
				},
			])
		).not.toThrow();
	});

	it.each([2027, 2028])(
		'knows the championship cups of %i by their name: only the GBL one is listed',
		(year) => {
			const active = getActiveLeagueDefinitions([
				{
					title: `LAIC ${year}`,
					cup: `laic${year}`,
					cp: 1500,
					showFormat: true,
				},
				{
					title: `LAIC ${year} GBL`,
					cup: `laic${year}gbl`,
					cp: 1500,
					showFormat: true,
				},
				{
					title: `EUIC ${year} Championship Series Cup`,
					cup: `euic${year}`,
					cp: 1500,
					showFormat: true,
				},
			]);

			expect(Object.keys(active)).toEqual([
				'great',
				'ultra',
				'master',
				`laic${year}gbl-1500`,
			]);
			expect(active[`laic${year}gbl-1500`]).toMatchObject({
				cpCap: 1500,
				format: `laic${year}gbl`,
				rankingFile: `laic${year}gbl-1500-league-pvp.json`,
			});
			expect(active[`laic${year}gbl-1500`].url).toContain(
				`/laic${year}gbl/overall/rankings-1500.json`
			);
		}
	);

	it('selects only visible ranking formats and permanent leagues', () => {
		const active = getActiveLeagueDefinitions([
			{ title: 'Visible', cup: 'mega', cp: 1500, showFormat: true },
			{
				title: 'Hidden ranking',
				cup: 'premier',
				cp: 10000,
				showFormat: true,
				hideRankings: true,
			},
			{ title: 'Cup only', cup: 'little', cp: 500, showCup: true },
		]);

		expect(Object.keys(active)).toEqual([
			'great',
			'ultra',
			'master',
			'mega-1500',
		]);
	});
});

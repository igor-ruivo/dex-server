import {
	calculateCP,
	SUPER_MEGA_BEST_IV_LEVEL,
} from '../../computations/best-iv-spread-calculator';
import { MAX_LEVEL } from '../../computations/utils';
import { POKEMON_CONFIG } from '../pokemon/config/pokemon-config';
import type { IDataFetcher } from '../services/data-fetcher';
import type { BasePokemon, GameMasterData } from '../types/pokemon';
import type {
	BadIvPattern,
	PerLevelPatterns,
	SpeciesSearchMetadataMap,
} from '../types/species-search-metadata';
import {
	type BestIvs,
	type ExtraTeamLeague,
	ivsKeyForCap,
	type PvPokeMove,
	TEAM_LEAGUES,
	type TeamBuilderData,
	type TeamBuilderForm,
	type TeamBuilderMove,
	type TeamLeague,
} from '../types/teams';
import {
	cupMetaGroupUrls,
	metaGroupUrl,
	overridesUrl,
	PVPOKE_MOVES_URL,
	TEAM_LEAGUE_CP,
} from './config';
import {
	buildSimulatorStatus,
	findChangedSimulatorSources,
	findUnknownMechanics,
} from './simulator-guard';

interface RawGroupEntry {
	speciesId: string;
}
interface RawOverride {
	speciesId: string;
	weight?: number;
}

/** Ranked species per league (the keys of each `*-league-pvp.json`). */
export type RankedSpeciesByLeague = Record<string, ReadonlyArray<string>>;

/** How many species a cup's meta group falls back to (its ranking's best) when PvPoke has no group file for it — about the size of Great League's. */
const FALLBACK_META_SIZE = 44;

/** Great / Ultra / Master League CP caps (Master has none). */
const LEAGUE_CP_CAPS: Record<TeamLeague, number> = {
	great: 1500,
	ultra: 2500,
	master: Number.MAX_VALUE,
};

/**
 * The rank-1 spread to rate a species with, from the tied-for-best (stat product) patterns
 * `species-search-metadata.json` already computes: level-50 only (Best Buddy is ignored, like
 * PvPoke), and on a tie the highest numbers win — Attack first, then Defense, then HP. The level is
 * the highest one at which that spread still fits the league's CP cap, up to `maxLevel` (the level ceiling the patterns
 * were computed for: 50, or 52 for a Super Max Mega).
 */
export const pickBestIvs = (
	patterns: ReadonlyArray<BadIvPattern>,
	baseStats: { atk: number; def: number; hp: number },
	cpCap: number,
	maxLevel: number = MAX_LEVEL
): BestIvs | undefined => {
	const best = [...patterns].sort(
		(a, b) => b.A - a.A || b.D - a.D || b.S - a.S
	)[0];
	if (!best) return undefined;

	for (let index = (maxLevel - 1) * 2; index >= 0; index--) {
		if (
			calculateCP(
				baseStats.atk,
				best.A,
				baseStats.def,
				best.D,
				baseStats.hp,
				best.S,
				index
			) <= cpCap
		) {
			return [index / 2 + 1, best.A, best.D, best.S];
		}
	}
	return undefined;
};

/** PvPoke's own move abbreviation: an explicit one, else the initials of the move id's words. */
export const moveAbbreviation = (
	move: Pick<PvPokeMove, 'moveId' | 'abbreviation'>
): string =>
	move.abbreviation ??
	move.moveId
		.split('_')
		.map((word) => word.charAt(0))
		.join('');

/** Who counts for more or less than one as an opponent (for nothing, with a weight of 0), under the id the rankings have it by. */
export const opponentWeights = (
	overrides: ReadonlyArray<RawOverride>,
	idOf: (speciesId: string) => string
): Record<string, number> => {
	const weights: Record<string, number> = {};
	for (const { speciesId, weight = 1 } of overrides) {
		const id = idOf(speciesId);
		weights[id] = Math.max(weight, weights[id] ?? 0);
	}
	return Object.fromEntries(
		Object.entries(weights).filter(([, weight]) => weight !== 1)
	);
};

/**
 * PvPoke always has some opponents of a permanent league count for more than the rest. When none does, its file has changed its format,
 * and everyone counting the same would go unnoticed.
 */
export const assertWeighted = (
	league: string,
	weights: Record<string, number>
): Record<string, number> => {
	if (Object.values(weights).some((weight) => weight > 1)) return weights;
	throw new Error(
		`PvPoke's overrides for ${league} have no weights: did the format of the file change?`
	);
};

const toTeamBuilderMove = (move: PvPokeMove): TeamBuilderMove => {
	const out: TeamBuilderMove = {
		abbreviation: moveAbbreviation(move),
		type: move.type,
		power: move.power,
		energy: move.energy,
		energyGain: move.energyGain,
		cooldown: move.cooldown,
		turns: move.turns,
	};
	if (move.buffs) {
		out.buffs = move.buffs;
		out.buffTarget = move.buffTarget ?? 'self';
		out.buffApplyChance = Number.parseFloat(String(move.buffApplyChance ?? 1));
		if (move.buffsSelf) out.buffsSelf = move.buffsSelf;
		if (move.buffsOpponent) out.buffsOpponent = move.buffsOpponent;
	}
	if (move.category) out.category = move.category;
	if (move.damageMethod) out.damageMethod = move.damageMethod;
	if (move.tags?.length) out.tags = move.tags;
	return out;
};

class TeamBuilderParser {
	constructor(
		private readonly dataFetcher: IDataFetcher,
		private readonly gameMaster: GameMasterData
	) {}

	async parse(
		rankedSpecies: RankedSpeciesByLeague,
		bestIvSpreads: SpeciesSearchMetadataMap,
		extraLeagues: ReadonlyArray<ExtraTeamLeague> = []
	): Promise<TeamBuilderData> {
		console.log('Fetching PvPoke team-builder sources...');
		const [rawMoves, rawPokemon, groups, extraGroups, weights] =
			await Promise.all([
				this.dataFetcher.fetchJson<Array<PvPokeMove>>(PVPOKE_MOVES_URL),
				this.dataFetcher.fetchJson<Array<BasePokemon>>(
					POKEMON_CONFIG.SOURCE_URL
				),
				Promise.all(
					TEAM_LEAGUES.map((league) =>
						this.dataFetcher.fetchJson<Array<RawGroupEntry>>(
							metaGroupUrl(league)
						)
					)
				),
				Promise.all(
					extraLeagues.map((league) => this.fetchCupMeta(league, rankedSpecies))
				),
				this.fetchWeights(extraLeagues),
			]);

		const simulator = buildSimulatorStatus(
			await findChangedSimulatorSources(this.dataFetcher),
			findUnknownMechanics(rawMoves, rawPokemon)
		);
		if (!simulator.verified) {
			console.warn(
				`PvPoke simulator changed or uses unknown mechanics — Teams threat score is unverified:`,
				simulator
			);
		}

		const moves: Record<string, TeamBuilderMove> = {};
		for (const move of rawMoves) {
			moves[move.moveId] = toTeamBuilderMove(move);
		}

		return {
			...this.buildBuilderData(
				rawPokemon,
				moves,
				groups,
				rankedSpecies,
				bestIvSpreads,
				extraLeagues,
				extraGroups
			),
			weights,
			simulator,
		};
	}

	/** How much each species counts for as an opponent, for every league PvPoke has weights for: always the three permanent ones. */
	private async fetchWeights(
		extraLeagues: ReadonlyArray<ExtraTeamLeague>
	): Promise<TeamBuilderData['weights']> {
		const fetchOf = async (format: string, cpCap: number) =>
			opponentWeights(
				await this.dataFetcher.fetchJson<Array<RawOverride>>(
					overridesUrl(format, cpCap)
				),
				(id) => this.gameMaster[id]?.aliasId ?? id
			);
		const entries = await Promise.all([
			...TEAM_LEAGUES.map(
				async (league) =>
					[
						league,
						assertWeighted(
							league,
							await fetchOf('all', TEAM_LEAGUE_CP[league])
						),
					] as const
			),
			...extraLeagues.map(async ({ id, format, cpCap }) => {
				try {
					return [id, await fetchOf(format, cpCap)] as const;
				} catch {
					// none for this cup
					return undefined;
				}
			}),
		]);
		return Object.fromEntries(entries.filter((entry) => entry !== undefined));
	}

	/**
	 * A cup's meta group: PvPoke's own quick-fill group for its format when there is one, else the best of the cup's ranking
	 * (a cup PvPoke has no group for yet, e.g. a brand new one).
	 */
	private async fetchCupMeta(
		league: ExtraTeamLeague,
		rankedSpecies: RankedSpeciesByLeague
	): Promise<Array<string>> {
		for (const url of cupMetaGroupUrls(league.format, league.cpCap)) {
			try {
				const group =
					await this.dataFetcher.fetchJson<Array<RawGroupEntry>>(url);
				if (Array.isArray(group) && group.length > 0) {
					return group.map((g) => g.speciesId);
				}
			} catch {
				// no such group file: try the next name, then the fallback
			}
		}
		return (rankedSpecies[league.id] ?? []).slice(0, FALLBACK_META_SIZE);
	}

	private buildBuilderData(
		rawPokemon: Array<BasePokemon>,
		moves: Record<string, TeamBuilderMove>,
		groups: Array<Array<RawGroupEntry>>,
		rankedSpecies: RankedSpeciesByLeague,
		bestIvSpreads: SpeciesSearchMetadataMap,
		extraLeagues: ReadonlyArray<ExtraTeamLeague>,
		extraGroups: Array<Array<string>>
	): Omit<TeamBuilderData, 'simulator' | 'weights'> {
		const rawById = new Map(rawPokemon.map((p) => [p.speciesId, p]));
		const ivs: TeamBuilderData['ivs'] = {};
		const superMegaIvs: TeamBuilderData['superMegaIvs'] = {};
		const forms: Record<string, TeamBuilderForm> = {};
		const pools: TeamBuilderData['pools'] = {};

		const otherCaps = [
			...new Set(
				extraLeagues
					.map((league) => league.cpCap)
					.filter((cap) => ivsKeyForCap(cap).startsWith('cap-'))
			),
		];

		const addIvs = (speciesId: string) => {
			const raw = rawById.get(speciesId);
			if (!raw) {
				throw new Error(
					`Ranked species ${speciesId} is missing from PvPoke's pokemon.json`
				);
			}
			// A Shadow shares its normal form's spreads (same base stats), and a battle-only alternate form
			// (Mimikyu Busted, Morpeko Hangry…) its original form's. A form that is its own original but isn't
			// released (Minior Meteor) borrows from the form that changes into it (Minior Core).
			const source = [
				speciesId,
				this.gameMaster[speciesId]?.nonShadowSpecies,
				raw.originalFormId,
				rawPokemon.find((p) => p.formChange?.alternativeFormId === speciesId)
					?.speciesId,
			].find((id) => id && bestIvSpreads[id]?.bestIvSpreads);
			if (!source) {
				throw new Error(
					`No best IV spreads for ${speciesId} in species-search-metadata`
				);
			}
			const spreads = bestIvSpreads[source].bestIvSpreads;

			const entry: TeamBuilderData['ivs'][string] = {};
			for (const league of TEAM_LEAGUES) {
				const picked = pickBestIvs(
					spreads[league].level50,
					raw.baseStats,
					LEAGUE_CP_CAPS[league]
				);
				if (picked) entry[league] = picked;
			}
			// Any other CP cap a cup uses (e.g. a Little Cup's 500): its spread comes from the same generated
			// species-search-metadata as the others (see `computeBestIvSpreads`), not a computation of its own.
			for (const cap of otherCaps) {
				const patterns = (
					spreads as Record<string, PerLevelPatterns | undefined>
				)[ivsKeyForCap(cap)]?.level50;
				if (!patterns) {
					throw new Error(
						`No best IV spreads for ${speciesId} at ${cap} CP in species-search-metadata`
					);
				}
				const picked = pickBestIvs(patterns, raw.baseStats, cap);
				if (picked) entry[ivsKeyForCap(cap)] = picked;
			}
			ivs[speciesId] = entry;

			// A Super Max Mega's level ceiling is 52, which can change its best spread wherever it fits a capped league's CP at
			// level 50 — so it gets its own, from the level-52 patterns species-search-metadata ships for it alone.
			if (this.gameMaster[speciesId]?.isSuperMega) {
				const superEntry: TeamBuilderData['superMegaIvs'][string] = {};
				for (const key of [
					...TEAM_LEAGUES,
					...otherCaps.map((cap) => ivsKeyForCap(cap)),
				]) {
					const patterns = (
						spreads as Record<string, PerLevelPatterns | undefined>
					)[key]?.level52;
					if (!patterns) {
						throw new Error(
							`No level-${SUPER_MEGA_BEST_IV_LEVEL} best IV spreads for Super Max Mega ${speciesId} (${key}) in species-search-metadata`
						);
					}
					const cap = TEAM_LEAGUES.includes(key as TeamLeague)
						? LEAGUE_CP_CAPS[key as TeamLeague]
						: Number(key.replace('cap-', ''));
					const picked = pickBestIvs(
						patterns,
						raw.baseStats,
						cap,
						SUPER_MEGA_BEST_IV_LEVEL
					);
					if (picked) superEntry[key] = picked;
				}
				superMegaIvs[speciesId] = superEntry;
			}
			const pool = this.gameMaster[speciesId];
			pools[speciesId] = {
				fast: [...(pool?.fastMoves ?? raw.fastMoves)],
				charged: [
					...new Set(
						pool?.chargedMoves ?? [
							...raw.chargedMoves,
							...(raw.extraChargedMoves ?? []),
						]
					),
				],
				elite: [...(pool?.eliteMoves ?? raw.eliteMoves ?? [])],
				legacy: [...(pool?.legacyMoves ?? raw.legacyMoves ?? [])],
			};
		};

		for (const league of [
			...TEAM_LEAGUES,
			...extraLeagues.map((extra) => extra.id),
		]) {
			for (const speciesId of rankedSpecies[league] ?? []) {
				if (!ivs[speciesId]) addIvs(speciesId);
			}
		}

		for (const raw of rawPokemon) {
			if (!raw.formChange && !raw.originalFormId && !raw.nativeStatBuffs) {
				continue;
			}
			const form: TeamBuilderForm = {
				speciesId: raw.speciesId,
				baseStats: raw.baseStats,
				types: raw.types,
				fastMoves: raw.fastMoves,
				chargedMoves: raw.chargedMoves,
			};
			if (raw.formChange) form.formChange = raw.formChange;
			if (raw.originalFormId) form.originalFormId = raw.originalFormId;
			if (raw.nativeStatBuffs) form.nativeStatBuffs = raw.nativeStatBuffs;
			forms[raw.speciesId] = form;
			if (!ivs[raw.speciesId]) addIvs(raw.speciesId);
		}

		for (const form of Object.values(forms)) {
			for (const moveId of [...form.fastMoves, ...form.chargedMoves]) {
				if (!moves[moveId]) {
					throw new Error(`Form ${form.speciesId} uses unknown move ${moveId}`);
				}
			}
		}

		return {
			moves,
			ivs,
			superMegaIvs,
			forms,
			pools,
			excludedThreats: rawPokemon
				.filter((p) => p.tags?.includes('teambuilderexclude'))
				.map((p) => p.speciesId),
			meta: {
				...Object.fromEntries(
					TEAM_LEAGUES.map((league, i) => [
						league,
						groups[i].map((g) => g.speciesId),
					])
				),
				...Object.fromEntries(
					extraLeagues.map((league, i) => [league.id, extraGroups[i]])
				),
			},
		};
	}
}

export default TeamBuilderParser;

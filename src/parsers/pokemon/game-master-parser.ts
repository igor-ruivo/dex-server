import type { IDataFetcher } from '../services/data-fetcher';
import type {
	BasePokemon,
	GameMasterData,
	GameMasterPokemon,
	IGameMasterMove,
} from '../types/pokemon';
import { POKEMON_CONFIG } from './config/pokemon-config';
import { SYNTHETIC_POKEMON } from './data/synthetic-pokemon';
import type ImageHostResolver from './utils/image-host-resolver';
import ImageUrlBuilder from './utils/image-url-builder';
import PokemonTransformer from './utils/pokemon-transformer';
import PokemonValidator from './utils/pokemon-validator';
export interface IPokemonDomains {
	allDomain: Array<GameMasterPokemon>;
	normalDomain: Array<GameMasterPokemon>;
	nonShadowDomain: Array<GameMasterPokemon>;
	nonMegaDomain: Array<GameMasterPokemon>;
	nonMegaNonShadowDomain: Array<GameMasterPokemon>;
}

/**
 * Returns all relevant domains from the Game Master data.
 */
export const getDomains = (
	gameMasterPokemon: GameMasterData
): IPokemonDomains => {
	const allDomain = Object.values(gameMasterPokemon).filter((p) => !p.aliasId);

	const nonShadowDomain = allDomain.filter((p) => !p.isShadow);
	const nonMegaDomain = allDomain.filter((p) => !p.isMega);

	const nonMegaNonShadowDomain = nonShadowDomain.filter((p) => !p.isMega);
	const normalDomain = nonMegaNonShadowDomain.filter(
		(p) => !(p.isBeast || p.isLegendary || p.isMythical)
	);

	return {
		allDomain,
		normalDomain,
		nonMegaDomain,
		nonShadowDomain,
		nonMegaNonShadowDomain,
	};
};

class GameMasterParser {
	constructor(
		private readonly dataFetcher: IDataFetcher,
		private readonly moves: Record<string, IGameMasterMove>,
		private readonly imageHostResolver?: ImageHostResolver
	) {}

	async parse() {
		console.log('Fetching Pokemon Game Master data...');

		try {
			const rawData = await this.dataFetcher.fetchJson<Array<BasePokemon>>(
				POKEMON_CONFIG.SOURCE_URL
			);
			console.log(`Found ${rawData.length} Pokemon in source data`);

			// Combine source data with synthetic Pokemon
			const rawIds = new Set(rawData.map((p) => p.speciesId));

			const dedupedSynthetic = SYNTHETIC_POKEMON.filter(
				(p) => !rawIds.has(p.speciesId)
			);

			const allPokemon = [...rawData, ...dedupedSynthetic];

			const pokemonDictionary = this.transformData(allPokemon, this.moves);
			await this.resolveImageHosts(pokemonDictionary);
			console.log(
				`Successfully parsed ${Object.keys(pokemonDictionary).length} Pokemon`
			);

			return pokemonDictionary;
		} catch (error) {
			console.error('Failed to parse Game Master data:', error);
			throw error;
		}
	}

	private transformData(
		rawData: Array<BasePokemon>,
		knownMoves: Record<string, IGameMasterMove>
	): GameMasterData {
		const seenSpecies = new Set<string>();
		const pokemonDictionary: GameMasterData = {};

		// Filter and process Pokemon
		const validPokemon = rawData.filter(
			(pokemon) =>
				PokemonValidator.isValidPokemon(pokemon) &&
				!seenSpecies.has(pokemon.speciesId)
		);

		for (const pokemon of validPokemon) {
			seenSpecies.add(pokemon.speciesId);

			const transformed = this.transformPokemon(pokemon, rawData);
			if (transformed) {
				pokemonDictionary[pokemon.speciesId] = transformed;
				this.checkPokemonMoves(transformed, knownMoves);
			}
		}

		// Apply manual corrections
		this.applyManualCorrections(pokemonDictionary);

		return pokemonDictionary;
	}

	/** Points every official-artwork `imageUrl` at the host that actually serves it. */
	private async resolveImageHosts(pokemonDictionary: GameMasterData) {
		if (!this.imageHostResolver) {
			return;
		}

		const pokemon = Object.values(pokemonDictionary).filter((p) => !p.aliasId);
		const resolved = await this.imageHostResolver.resolveAll(
			pokemon.map((p) => p.imageUrl)
		);
		for (const p of pokemon) {
			p.imageUrl = resolved.get(p.imageUrl) ?? p.imageUrl;
		}
	}

	private checkPokemonMoves(
		pokemon: GameMasterPokemon,
		knownMoves: Record<string, IGameMasterMove>
	) {
		const allPokemonMoves = new Set([
			...(pokemon.eliteMoves ?? []),
			...pokemon.fastMoves,
			...pokemon.chargedMoves,
			...(pokemon.legacyMoves ?? []),
			...(pokemon.extraChargedMoves ?? []),
		]);

		for (const move of allPokemonMoves) {
			if (!knownMoves[move]) {
				throw new Error(
					`${move} isn't a known move! (Pokémon species: ${pokemon.speciesId})`
				);
			}
		}
	}

	private isNormalPokemonAndHasShadowVersion(
		pokemon: BasePokemon,
		allPokemon: Array<BasePokemon>
	) {
		if (PokemonValidator.isShadowPokemon(pokemon)) {
			return false;
		}

		if (PokemonValidator.isMegaPokemon(pokemon)) {
			const megaTerm = '_mega';
			const primalTerm = '_primal';
			if (
				!pokemon.speciesId.includes(megaTerm) &&
				!pokemon.speciesId.includes(primalTerm)
			) {
				throw new Error(
					`${pokemon.speciesId} doesn't have a well defined id for base type!`
				);
			}

			const baseVersionId = pokemon.speciesId
				.split(megaTerm)[0]
				.split(primalTerm)[0];
			const basePkm = allPokemon.find((a) => a.speciesId === baseVersionId);
			if (!basePkm) {
				throw new Error(`${baseVersionId} doesn't exist in game master!`);
			}

			pokemon = basePkm;
		}

		return allPokemon.some(
			(p) =>
				p.speciesId !== pokemon.speciesId &&
				!p.aliasId &&
				p.dex === pokemon.dex &&
				PokemonValidator.isShadowPokemon(p) &&
				p.types.length === pokemon.types.length &&
				p.types.every((t) => pokemon.types.includes(t))
		);
	}

	private transformPokemon(
		pokemon: BasePokemon,
		allPokemon: Array<BasePokemon>
	): GameMasterPokemon | null {
		try {
			const isShadow = PokemonValidator.isShadowPokemon(pokemon);
			const isMega = PokemonValidator.isMegaPokemon(pokemon);
			const goForm = PokemonTransformer.getGoForm(pokemon.speciesName);

			// Calculate form for image URLs using the original logic
			const idForIndexCalc = pokemon.speciesId.replace('_shadow', '');
			const repeatedDexs = allPokemon.filter(
				(p) =>
					PokemonValidator.isValidPokemon(p) &&
					p.dex === pokemon.dex &&
					!PokemonValidator.isShadowPokemon(p) &&
					!p.aliasId
			);

			const currentIndex = repeatedDexs.findIndex(
				(p) => p.speciesId === idForIndexCalc
			);
			if (currentIndex === -1) {
				console.log(
					`Couldn't find matching species id for ${pokemon.speciesId} (alias: ${pokemon.aliasId})`
				);
			}

			let imageForm = '';
			if (currentIndex > 0) {
				imageForm = (currentIndex + 1).toString();
			}

			return {
				dex: pokemon.dex,
				speciesId: pokemon.speciesId,
				speciesName: PokemonTransformer.sexConverter(
					PokemonTransformer.cleanSpeciesName(pokemon.speciesName)
				),
				types: PokemonTransformer.transformTypes(pokemon.types),
				imageUrl: ImageUrlBuilder.buildImageUrl(pokemon, imageForm),
				goImageUrl: ImageUrlBuilder.buildGoImageUrlForPokemon(pokemon, goForm),
				shinyGoImageUrl: ImageUrlBuilder.buildShinyGoImageUrlForPokemon(
					pokemon,
					goForm
				),
				baseStats: pokemon.baseStats,
				fastMoves: pokemon.fastMoves,
				chargedMoves: [
					...pokemon.chargedMoves,
					...(pokemon.extraChargedMoves ?? []),
					...(isShadow
						? ['FRUSTRATION']
						: this.isNormalPokemonAndHasShadowVersion(pokemon, allPokemon)
							? ['RETURN']
							: []),
				],
				extraChargedMoves: pokemon.extraChargedMoves ?? [],
				eliteMoves: pokemon.eliteMoves ?? [],
				legacyMoves: pokemon.legacyMoves ?? [],
				isShadow,
				isMega,
				isSuperMega: PokemonValidator.hasTag(pokemon, 'supermega'),
				family: pokemon.family,
				aliasId: pokemon.aliasId,
				form: PokemonTransformer.getForm(pokemon.speciesName),
				isLegendary: PokemonValidator.hasTag(pokemon, 'legendary'),
				isMythical: PokemonValidator.hasTag(pokemon, 'mythical'),
				isBeast: PokemonValidator.hasTag(pokemon, 'ultrabeast'),
			};
		} catch (error) {
			console.error(error);
			return null;
		}
	}

	/**
	 * Returns the Pokémon's family object, creating it (with the given id) when
	 * the source data doesn't provide one. Some species (corsola, corsola_galarian,
	 * gastrodon) ship with no `family` at all, so corrections must be able to seed it.
	 */
	private ensureFamily(
		pokemon: GameMasterPokemon | undefined,
		familyId: string
	) {
		if (!pokemon) {
			return undefined;
		}
		pokemon.family = { ...(pokemon.family ?? {}), id: familyId };
		return pokemon.family;
	}

	private applyManualCorrections(pokemonDictionary: GameMasterData): void {
		// Apply any manual corrections needed
		const gastrodonFamily = this.ensureFamily(
			pokemonDictionary.gastrodon,
			'FAMILY_SHELLOS'
		);
		if (gastrodonFamily) {
			gastrodonFamily.parent = 'shellos';
		}

		const cursolaFamily = this.ensureFamily(
			pokemonDictionary.cursola,
			'FAMILY_CORSOLA'
		);
		if (cursolaFamily) {
			cursolaFamily.parent = 'corsola_galarian';
		}

		this.ensureFamily(pokemonDictionary.corsola, 'FAMILY_CORSOLA');

		const corsolaGalarianFamily = this.ensureFamily(
			pokemonDictionary.corsola_galarian,
			'FAMILY_CORSOLA'
		);
		if (corsolaGalarianFamily) {
			corsolaGalarianFamily.evolutions = ['cursola'];
		}

		const darmanitanShadow = pokemonDictionary.darmanitan_standard_shadow;
		if (darmanitanShadow?.family) {
			darmanitanShadow.family.parent = 'darumaka_shadow';
		}

		// Handle golisopodsh alias
		const golisopodsh = pokemonDictionary.golisopodsh;
		if (golisopodsh) {
			golisopodsh.aliasId = 'golisopod';
		}

		// set mega slowbro to supermega
		const megaSlowbro = pokemonDictionary.slowbro_mega;
		if (megaSlowbro) {
			megaSlowbro.isSuperMega = true;
		}

		// set swalotm alias
		const swalotm = pokemonDictionary.swalotm;
		if (swalotm) {
			swalotm.aliasId = 'swalot';
		}
	}
}

export default GameMasterParser;

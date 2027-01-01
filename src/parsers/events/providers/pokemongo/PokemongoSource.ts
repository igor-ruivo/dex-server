import type HttpDataFetcher from '../../../services/data-fetcher';
import {
	AvailableLocales,
	pairEventTranslations,
} from '../../../services/gamemaster-translator';
import type {
	EventBlock,
	IEntry,
	IEventSource,
	IParsedEvent,
	IPokemonGoEventBlockParser,
	IPokemonGoHtmlParser,
	PokemonGoPost,
} from '../../../types/events';
import type { GameMasterData, GameMasterPokemon } from '../../../types/pokemon';
import {
	maxBattleHeadedLinesOf,
	maxBattleLinesOf,
	maxBattleTier,
	maxFormOfTitle,
	mergeMaxEntries,
	parseMaxBattleEntries,
	parseTieredMaxBattleEntries,
} from '../../utils/max-battles';
import { parseMilestoneSection } from '../../utils/milestones';
import { parseEventDateRange } from '../../utils/normalization';
import PokemonMatcher, {
	extractPokemonSpeciesIdsFromElements,
} from '../../utils/pokemon-matcher';
import { FEATURED_REWARDS_TITLE, sectionBlocks } from '../../utils/rewards';
import { parseRichBlocks } from '../../utils/rich-text';
import PokemonGoNewsParser from './news-parsers/NewsParser';
import PokemonGoPostParser from './news-parsers/PostParser';
import PokemonGoFetcher from './PokemongoFetcher';

/**
 * Constants for event section types.
 */
const EVENT_SECTION_TYPES = {
	BONUSES: [
		'Bonuses',
		'Event bonus',
		'Event Bonus',
		'Event bonuses',
		'Event Bonuses',
		'Bonuses',
	],
	WILD_ENCOUNTERS: [
		'Wild encounters',
		'Wild Encounters',
		'Event-themed Pokémon',
		'Sparkle O’Clock',
	],
	EGGS: ['Eggs'],
	LURES: [
		'Encounters from Lure Modules',
		'Lure Module Bonus',
		'Increased Glacial Lure Encounters',
		'Increased Mossy Lure Encounters',
		'Increased Magnetic Lure Encounters',
		'Increased Rainy Lure Encounters',
		'Increased Golden Lure Encounters',
		'Increased Lure Module Encounters',
	],
	RESEARCH: [
		'Field Research Task Rewards',
		'Field Research Task Encounters',
		'Field Research task encounters',
		'Field Research task rewards',
		'Field Research',
		'Timed Research',
		'Paid Timed Research',
		'Community Day Special Research',
		'Free Timed Research',
		'Collection Challenges',
		'Featured Pokémon and Rewards',
		'Featured Rewards',
	],
	RAIDS: ['Raids', 'Shadow Raids', 'Shadow Raid debut', 'Shadow Raid Debut'],
	INCENSE: [
		'Incense Encounters',
		'Increased Incense encounters',
		'Increased Incense Encounters',
	],
	FEATURED: ['Featured Pokémon'],
	/** Lists its Pokémon by plain name under a heading per tier, so no "Dynamax" is needed next to a name. */
	MAX_BATTLES: ['Max Battles'],
	/** A GO Pass post's tiers of bonuses (what ranks of the pass earn), read as the season page's milestone cards are. */
	MILESTONES: ['Major Milestone Bonuses'],
	DEBUT: ['Pokémon Debut', 'Mega-Evolved Pokémon Debut'],
};

/** The egg distance a text names ("from 2 km Eggs" gives "2"), as an egg entry's kind; none when it names no distance. */
const eggDistanceOf = (text: string): string | undefined =>
	/(?<![\d.])(1|2|5|7|10|12)\s*-?\s*km\s+eggs?\b/i.exec(text)?.[1];

/**
 * Adds parsed Pokémon to a list: one already there keeps its place and can only gain the shiny flag (the same species named
 * by two sections is shiny if either says so), so the order the sections come in never decides it.
 */
const mergeEntries = (list: Array<IEntry>, parsed: Array<IEntry>): void => {
	for (const entry of parsed) {
		const existing = list.find((other) => other.speciesId === entry.speciesId);
		if (!existing) list.push(entry);
		else if (entry.shiny) existing.shiny = true;
	}
};

/**
 * Constants for block level HTML elements.
 */
const BLOCK_LEVEL_ELEMENTS: Array<string> = [
	'P',
	'DIV',
	'LI',
	'UL',
	'OL',
	'SECTION',
	'ARTICLE',
	'HEADER',
	'FOOTER',
	'NAV',
	'ASIDE',
	'MAIN',
	'H1',
	'H2',
	'H3',
	'H4',
	'H5',
	'H6',
	'BLOCKQUOTE',
	'PRE',
	'ADDRESS',
	'DL',
	'DT',
	'DD',
	'FIGURE',
	'FIGCAPTION',
	'HR',
	'TABLE',
	'THEAD',
	'TBODY',
	'TFOOT',
	'TR',
	'TH',
	'TD',
	'FORM',
	'FIELDSET',
	'LEGEND',
];

/**
 * Builds a unique event ID from the post URL and subevent index.
 */
const buildEventId = (post: PokemonGoPost, index: number): string => {
	const idBase = post.url.includes('/post/')
		? post.url.split('/post/')[1]
		: post.url.split('/news/')[1];
	return idBase.replaceAll('/', '') + '-' + String(index);
};

// `es-MX` and `zh-Hant` are the only two `AvailableLocales` values with
// meaningful casing/hyphenation — everything else is already
// all-lowercase. `extractLocaleFromPath` below has to lowercase the whole
// URL to match reliably (a link's casing isn't guaranteed), so it needs this
// map to translate back from a lowercased segment to the real,
// correctly-cased enum value; naively casting the lowercased segment `as
// AvailableLocales` (the previous approach) type-checks but is wrong at
// runtime for exactly these two — `'es-mx'`/`'zh-hant'` never equals
// `AvailableLocales.esMx`/`AvailableLocales.zhHant`, so `pairEventTranslations`
// silently failed to find a match for either and shipped an empty
// title/subtitle/bonuses for both in events.json, while every other locale
// (already lowercase, so unaffected by the lowercasing) worked fine.
const LOCALE_BY_LOWERCASE = new Map<string, AvailableLocales>(
	Object.values(AvailableLocales).map((locale) => [
		locale.toLowerCase(),
		locale,
	])
);

/**
 * Extracts the locale from the event's url path.
 */
export const extractLocaleFromPath = (path: string): AvailableLocales => {
	const url = path.toLocaleLowerCase();

	const match = /\/([a-z_-]{1,7})\/news\//.exec(url);
	const fromRegex = match?.[1] && LOCALE_BY_LOWERCASE.get(match[1]);
	if (fromRegex) {
		return fromRegex;
	}

	const parts = url.split('/');
	if (
		parts.length > 3 &&
		parts[3] &&
		parts[3] !== 'news' &&
		parts[3] !== 'post'
	) {
		const fromPath = LOCALE_BY_LOWERCASE.get(parts[3]);
		if (fromPath) {
			return fromPath;
		}
	}
	return AvailableLocales.en;
};

/**
 * Builds the IParsedEvent object for a subevent.
 */
const buildEventObject = (
	post: PokemonGoPost,
	parser: IPokemonGoHtmlParser,
	subEvent: IPokemonGoEventBlockParser,
	startDate: number,
	endDate: number,
	dateRanges: Array<{ start: number; end: number }>,
	parsedContent: EventBlock,
	index: number,
	isSingleSubEvent: boolean
): IParsedEvent => {
	return {
		id: buildEventId(post, index),
		url: post.url,
		title: parser.getTitle(),
		subtitle: subEvent.subTitle,
		startDate,
		endDate,
		dateRanges,
		imageUrl: isSingleSubEvent
			? parser.getImgUrl()
			: subEvent.imgUrl || parser.getImgUrl(),
		source: 'pokemongo' as const,
		wild: parsedContent.wild,
		raids: parsedContent.raids,
		eggs: parsedContent.eggs,
		researches: parsedContent.researches,
		incenses: parsedContent.incenses,
		lures: parsedContent.lures,
		maxBattles: parsedContent.maxBattles,
		bonuses: parsedContent.bonuses.length > 0 ? parsedContent.bonuses : [],
		bonusBlocks: parsedContent.bonusBlocks,
		milestoneSectionIndex: parsedContent.milestoneSectionIndex,
		milestoneBonuses: parsedContent.milestoneBonuses,
		rewardBlocks: parsedContent.rewardBlocks,
		rewardSectionIndex: parsedContent.rewardSectionIndex,
		locale: extractLocaleFromPath(post.url),
		bonusSectionIndex: parsedContent.bonusSectionIndex,
	};
};

/**
 * Event source for parsing Pokémon GO events from the official website.
 * Implements the IEventSource interface.
 */
class PokemonGoSource implements IEventSource {
	public name = 'pokemongo';
	private fetcher: PokemonGoFetcher;

	constructor(
		readonly dataFetcher: HttpDataFetcher,
		private readonly gameMasterPokemon: GameMasterData,
		private readonly domain: Array<GameMasterPokemon>
	) {
		this.fetcher = new PokemonGoFetcher(dataFetcher);
	}

	private getShorterUrlVersion(url: string) {
		if (url.includes('/news/')) {
			return url.split('/news/')[1];
		}

		return url.split('/post/')[1];
	}

	/**
	 * Parses all events from the provider using the given Game Master data.
	 */
	async parseEvents() {
		try {
			const posts = await this.fetcher.fetchAllPosts();
			const originalEvents = this.parseOriginalPosts(
				posts,
				this.gameMasterPokemon
			);
			const translatedEvents = this.parseTranslatedPosts(posts, originalEvents);

			return pairEventTranslations([...originalEvents, ...translatedEvents]);
		} catch {
			return [];
		}
	}

	/**
	 * Parses original English posts to extract full event data.
	 */
	private parseOriginalPosts(
		posts: Array<PokemonGoPost>,
		gameMasterPokemon: GameMasterData
	): Array<IParsedEvent> {
		const originalPosts = posts.filter((p) => p.locale === AvailableLocales.en);
		return originalPosts.flatMap((post) => {
			try {
				return this.parseSinglePost(post, gameMasterPokemon);
			} catch {
				return [];
			}
		});
	}

	/**
	 * Parses translated posts to extract bonus information only.
	 */
	private parseTranslatedPosts(
		posts: Array<PokemonGoPost>,
		originalEvents: Array<IParsedEvent>
	): Array<IParsedEvent> {
		const translatedPosts = posts.filter(
			(p) => p.locale !== AvailableLocales.en
		);
		return translatedPosts.flatMap((post) => {
			try {
				return this.parsePostForTranslations(post, originalEvents);
			} catch {
				return [];
			}
		});
	}

	/**
	 * Common logic for creating parser and iterating through subevents.
	 */
	private createParserAndGetSubEvents(post: PokemonGoPost) {
		const parser: IPokemonGoHtmlParser =
			post.type === 'post'
				? new PokemonGoPostParser(post.html)
				: new PokemonGoNewsParser(post.html);

		return { parser, subEvents: parser.getSubEvents() };
	}

	private parsePostForTranslations(
		post: PokemonGoPost,
		originalEvents: Array<IParsedEvent>
	): Array<IParsedEvent> {
		const { parser, subEvents } = this.createParserAndGetSubEvents(post);
		const events: Array<IParsedEvent> = [];

		const isSingleSubEvent = subEvents.length <= 2;

		for (let i = 0; i < subEvents.length; i++) {
			const subEvent: IPokemonGoEventBlockParser = subEvents[i];
			const sectionElements = subEvent.getEventBlocks();
			// Find the matching original event for this subevent
			const matchingOriginalEvent = originalEvents.find(
				(e) =>
					this.getShorterUrlVersion(e.url) ===
						this.getShorterUrlVersion(post.url) &&
					e.id.endsWith('-' + String(i)) &&
					e.bonusSectionIndex !== undefined
			);
			const bonusSectionIndex = matchingOriginalEvent?.bonusSectionIndex ?? -1;
			const parsedContent = this.parseTranslatedBonusFromPost(
				sectionElements,
				bonusSectionIndex,
				matchingOriginalEvent?.milestoneSectionIndex ?? -1,
				matchingOriginalEvent?.rewardSectionIndex ?? -1
			);
			const event = buildEventObject(
				post,
				parser,
				subEvent,
				0,
				0,
				[],
				parsedContent,
				i,
				isSingleSubEvent
			);

			events.push(event);
		}
		return events;
	}

	/**
	 * Creates an empty EventBlock with default values.
	 */
	private createEmptyEventBlock(bonusSectionIndex = -1): EventBlock {
		return {
			raids: [],
			wild: [],
			eggs: [],
			researches: [],
			incenses: [],
			lures: [],
			maxBattles: [],
			bonuses: [],
			bonusBlocks: [],
			bonusSectionIndex,
			milestoneSectionIndex: -1,
			rewardBlocks: [],
			rewardSectionIndex: -1,
		};
	}

	/**
	 * Parses bonus content from a section element.
	 */
	private parseBonusContent(sectionElement: Element): Array<string> {
		const bonusesArr: Array<string> = [];
		const sectionBodies = Array.from(
			sectionElement.children
		) as Array<HTMLElement>;

		for (let j = 1; j < sectionBodies.length; j++) {
			const bonusContainer = sectionBodies[j];
			if (bonusContainer) {
				const visualBonuses = this.extractBonusesVisualLines(bonusContainer);
				bonusesArr.push(...visualBonuses);
			}
		}

		return bonusesArr;
	}

	/** The bonuses of a section as formatted blocks: everything after its headline, with the bullet points, bold and footnotes kept. */
	private parseBonusBlocks(sectionElement: Element) {
		return parseRichBlocks(Array.from(sectionElement.children).slice(1));
	}

	private parseTranslatedBonusFromPost(
		sectionElements: Array<Element>,
		bonusSectionIndex: number,
		milestoneSectionIndex = -1,
		rewardSectionIndex = -1
	): EventBlock {
		const eventBlock = this.createEmptyEventBlock(bonusSectionIndex);

		// the rewards section too sits at the same place in every language, and has the same lines left out
		if (
			rewardSectionIndex !== -1 &&
			sectionElements.length > rewardSectionIndex
		) {
			eventBlock.rewardSectionIndex = rewardSectionIndex;
			eventBlock.rewardBlocks = sectionBlocks(
				sectionElements[rewardSectionIndex]
			);
		}

		// the milestone section sits at the same place in the post of every language
		if (
			milestoneSectionIndex !== -1 &&
			sectionElements.length > milestoneSectionIndex
		) {
			eventBlock.milestoneSectionIndex = milestoneSectionIndex;
			eventBlock.milestoneBonuses = parseMilestoneSection(
				sectionElements[milestoneSectionIndex]
			);
		}

		if (
			bonusSectionIndex === -1 ||
			sectionElements.length < bonusSectionIndex + 1
		) {
			return eventBlock;
		}

		const sectionElement = sectionElements[bonusSectionIndex];
		eventBlock.bonuses = this.parseBonusContent(sectionElement);
		eventBlock.bonusBlocks = this.parseBonusBlocks(sectionElement);

		return eventBlock;
	}

	/**
	 * Parses a single post and returns all subevents as IParsedEvent objects.
	 */
	private parseSinglePost(
		post: PokemonGoPost,
		gameMasterPokemon: GameMasterData
	): Array<IParsedEvent> {
		const { parser, subEvents } = this.createParserAndGetSubEvents(post);
		const events: Array<IParsedEvent> = [];

		const isSingleSubEvent = subEvents.length <= 2;

		for (let i = 0; i < subEvents.length; i++) {
			const subEvent: IPokemonGoEventBlockParser = subEvents[i];
			const dateRanges = parseEventDateRange(subEvent.dateString);
			if (dateRanges.length === 0) {
				continue;
			}

			const startDate = Math.min(...dateRanges.map((r) => r.start));
			const endDate = Math.max(...dateRanges.map((r) => r.end));
			const sectionElements = subEvent.getEventBlocks();
			const parsedContent = this.parseInnerEvent(
				sectionElements,
				gameMasterPokemon,
				this.domain,
				parser.getTitle().toLocaleLowerCase().includes('community day'),
				parser.getTitle().toLocaleLowerCase().includes('raid day'),
				parser.getTitle().toLocaleLowerCase(),
				startDate
			);
			const event = buildEventObject(
				post,
				parser,
				subEvent,
				startDate,
				endDate,
				dateRanges,
				parsedContent,
				i,
				isSingleSubEvent
			);

			if (this.eventIsRelevant(event)) {
				events.push(event);
			}
		}
		return events;
	}

	private eventIsRelevant(event: IParsedEvent) {
		return (
			event.locale !== AvailableLocales.en ||
			(((event.bonuses && event.bonuses.length > 0) ||
				(event.wild && event.wild.length > 0) ||
				(event.raids && event.raids.length > 0) ||
				(event.researches && event.researches.length > 0) ||
				(event.eggs && event.eggs.length > 0) ||
				(event.incenses && event.incenses.length > 0) ||
				(event.maxBattles && event.maxBattles.length > 0) ||
				(event.rewardBlocks && event.rewardBlocks.length > 0) ||
				event.milestoneBonuses) &&
				event.dateRanges &&
				event.dateRanges.length > 0)
		);
	}

	/**
	 * Checks if a section is a bonus section by its type.
	 */
	private isBonusSection(sectionType: string): boolean {
		return EVENT_SECTION_TYPES.BONUSES.some(
			(bonusType) => sectionType === bonusType
		);
	}

	/**
	 * The Dynamax / Gigantamax Pokémon a section names ("Dynamax Uxie*: Appearing in Europe…", "Gigantamax Cinderace"), with
	 * the Max Battle tier it mentions. Only the sections that can say so are read: the featured and debut ones, and any whose
	 * own title speaks of Max Battles. For a post whose title says it is about Max Battles, the featured Pokémon are Max
	 * Pokémon even when the section does not repeat the form. Returns whether the section was one.
	 */
	private processMaxBattleSection(
		sectionType: string,
		sectionBodies: Array<HTMLElement>,
		eventData: EventBlock,
		gameMasterPokemon: GameMasterData,
		domain: Array<GameMasterPokemon>,
		title?: string,
		eventStart?: number
	): boolean {
		const isFeatured = EVENT_SECTION_TYPES.FEATURED.some(
			(x) => x === sectionType
		);
		if (
			!isFeatured &&
			!/dynamax|gigantamax|max battle|debut/i.test(sectionType)
		) {
			return false;
		}
		const matcher = new PokemonMatcher(gameMasterPokemon, domain);
		const lines = sectionBodies.slice(1).flatMap((body) => {
			const blocks = Array.from(body.querySelectorAll('li, p'));
			return (blocks.length > 0 ? blocks : [body])
				.map((block) => (block.textContent ?? '').replace(/\s+/g, ' ').trim())
				.filter(Boolean);
		});
		// a section that lists plain names under a heading per tier ("Five-Star Max Battles: Wednesday, November 11") is read first
		const headedLines = maxBattleHeadedLinesOf(sectionBodies.slice(1));
		let entries = EVENT_SECTION_TYPES.MAX_BATTLES.some((x) => x === sectionType)
			? parseTieredMaxBattleEntries(headedLines, matcher, eventStart)
			: [];
		if (entries.length === 0) {
			entries = parseMaxBattleEntries(lines, matcher);
		}
		const form = title ? maxFormOfTitle(title) : undefined;
		if (entries.length === 0 && isFeatured && form) {
			const tier = maxBattleTier(lines.join(' '));
			entries = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				matcher
			).map((entry) => ({ ...entry, kind: form, ...(tier ? { tier } : {}) }));
		}
		if (entries.length === 0) {
			return false;
		}
		mergeMaxEntries(eventData.maxBattles, entries);
		return true;
	}

	/**
	 * Processes a section of the event and updates the eventData object accordingly.
	 */
	private processEventSection(
		sectionType: string,
		sectionBodies: Array<HTMLElement>,
		eventData: EventBlock,
		gameMasterPokemon: GameMasterData,
		domain: Array<GameMasterPokemon>,
		isCommunityDay: boolean,
		isRaidDay: boolean,
		title?: string,
		eventStart?: number
	): void {
		if (
			this.processMaxBattleSection(
				sectionType,
				sectionBodies,
				eventData,
				gameMasterPokemon,
				domain,
				title,
				eventStart
			)
		) {
			return;
		}
		if (EVENT_SECTION_TYPES.WILD_ENCOUNTERS.some((x) => x === sectionType)) {
			const parsedPkm = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				new PokemonMatcher(gameMasterPokemon, domain)
			).filter((p) => !eventData.wild.some((w) => w.speciesId === p.speciesId));

			eventData.wild.push(...parsedPkm);
			return;
		}
		if (EVENT_SECTION_TYPES.EGGS.some((x) => x === sectionType)) {
			const parsedPkm = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				new PokemonMatcher(gameMasterPokemon, domain)
			).filter((p) => !eventData.eggs.some((w) => w.speciesId === p.speciesId));

			eventData.eggs.push(...parsedPkm);
			return;
		}
		if (
			EVENT_SECTION_TYPES.RESEARCH.some((x) => x === sectionType) ||
			EVENT_SECTION_TYPES.FEATURED.some((x) => x === sectionType) ||
			EVENT_SECTION_TYPES.DEBUT.some((x) => x === sectionType)
		) {
			if (isCommunityDay) {
				mergeEntries(
					eventData.wild,
					extractPokemonSpeciesIdsFromElements(
						sectionBodies,
						new PokemonMatcher(gameMasterPokemon, domain)
					)
				);
			}

			if (isRaidDay) {
				const parsedPkm = extractPokemonSpeciesIdsFromElements(
					sectionBodies,
					new PokemonMatcher(gameMasterPokemon, domain)
				).filter(
					(p) =>
						!eventData.raids.some((w) => w.speciesId === p.speciesId) &&
						(!title || title.includes(p.speciesId))
				);

				const updatedParsedPkm = parsedPkm.map((pkm) => {
					const gmEntry = gameMasterPokemon[pkm.speciesId];
					if (gmEntry?.isMega) {
						return { ...pkm, kind: 'mega' };
					}
					if (gmEntry?.isLegendary) {
						return { ...pkm, kind: '5' };
					}
					const kind = (pkm.kind ?? '').trim();
					// Official Pokémon GO HTML often omits the “X-star raids” text,
					// which leaves `kind` empty. In that case, default to 3★.
					if (!['1', '3', '5', 'mega'].includes(kind)) {
						return { ...pkm, kind: '3' };
					}
					return pkm;
				});

				eventData.raids.push(...updatedParsedPkm);
			}

			if (
				sectionBodies.some((b) =>
					b.textContent?.toLocaleLowerCase().includes('hatch')
				)
			) {
				const parsedPkm = extractPokemonSpeciesIdsFromElements(
					sectionBodies,
					new PokemonMatcher(gameMasterPokemon, domain)
				).filter(
					(p) => !eventData.eggs.some((w) => w.speciesId === p.speciesId)
				);

				// "Sandile will hatch much more frequently from 2 km Eggs": the distance of the egg is the entry's kind
				const distance = eggDistanceOf(
					sectionBodies.map((b) => b.textContent ?? '').join(' ')
				);
				eventData.eggs.push(
					...parsedPkm.map((p) => (distance ? { ...p, kind: distance } : p))
				);
				return;
			}

			if (
				sectionBodies.some(
					(b) =>
						b.textContent?.toLocaleLowerCase().includes('raid') &&
						(!b.textContent?.toLocaleLowerCase().includes('debut') ||
							b.textContent?.toLocaleLowerCase().includes('debut in'))
				)
			) {
				const parsedPkm = extractPokemonSpeciesIdsFromElements(
					sectionBodies,
					new PokemonMatcher(gameMasterPokemon, domain)
				).filter(
					(p) => !eventData.raids.some((w) => w.speciesId === p.speciesId)
				);

				const updatedParsedPkm = parsedPkm.map((pkm) => {
					const gmEntry = gameMasterPokemon[pkm.speciesId];
					if (gmEntry?.isMega) {
						return { ...pkm, kind: 'mega' };
					}
					if (gmEntry?.isLegendary) {
						return { ...pkm, kind: '5' };
					}
					const kind = (pkm.kind ?? '').trim();
					// If we don't know the raid tier from parsing, assume 3★.
					if (!['1', '3', '5', 'mega'].includes(kind)) {
						return { ...pkm, kind: '3' };
					}
					return pkm;
				});

				eventData.raids.push(...updatedParsedPkm);
				return;
			}

			const parsedPkm = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				new PokemonMatcher(gameMasterPokemon, domain)
			);

			// A Pokémon the text calls "Dynamax X" / "Gigantamax X" (a GO Pass's "encounter with Dynamax Meltan") is that Max Pokémon,
			// not the plain species: its form is the entry's kind.
			const maxForms = new Map(
				parseMaxBattleEntries(
					sectionBodies.flatMap(maxBattleLinesOf),
					new PokemonMatcher(gameMasterPokemon, domain)
				).map((e) => [e.speciesId, e.kind])
			);
			const researchPkm = parsedPkm.map((p) => {
				const form = maxForms.get(p.speciesId);
				return form ? { ...p, kind: form } : p;
			});

			// For now, assume featured pokémons are always related to researches. Their "you might encounter a Shiny one" is about
			// the wild, not about the research encounters, so they join the list as non-shiny: a research section that really
			// says so makes them shiny (see `mergeEntries`).
			if (!EVENT_SECTION_TYPES.DEBUT.some((x) => x === sectionType)) {
				const isFeatured = EVENT_SECTION_TYPES.FEATURED.some(
					(x) => x === sectionType
				);
				mergeEntries(
					eventData.researches,
					isFeatured
						? researchPkm.map((p) => ({ ...p, shiny: false }))
						: researchPkm
				);
			}

			return;
		}
		if (EVENT_SECTION_TYPES.RAIDS.some((x) => x === sectionType)) {
			const parsedPkm = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				new PokemonMatcher(gameMasterPokemon, domain)
			).filter(
				(p) => !eventData.raids.some((w) => w.speciesId === p.speciesId)
			);

			const updatedParsedPkm = parsedPkm.map((pkm) => {
				const gmEntry = gameMasterPokemon[pkm.speciesId];
				if (gmEntry?.isMega) {
					return { ...pkm, kind: 'mega' };
				}
				if (gmEntry?.isLegendary) {
					return { ...pkm, kind: '5' };
				}
				const kind = (pkm.kind ?? '').trim();
				// If we don't know the raid tier from parsing, assume 3★.
				if (!['1', '3', '5', 'mega'].includes(kind)) {
					return { ...pkm, kind: '3' };
				}
				return pkm;
			});

			eventData.raids.push(...updatedParsedPkm);
			return;
		}
		if (EVENT_SECTION_TYPES.INCENSE.some((x) => x === sectionType)) {
			const parsedPkm = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				new PokemonMatcher(gameMasterPokemon, domain)
			).filter(
				(p) => !eventData.incenses.some((w) => w.speciesId === p.speciesId)
			);

			eventData.incenses.push(...parsedPkm);
		}
		if (EVENT_SECTION_TYPES.LURES.some((x) => x === sectionType)) {
			const parsedPkm = extractPokemonSpeciesIdsFromElements(
				sectionBodies,
				new PokemonMatcher(gameMasterPokemon, domain)
			).filter(
				(p) => !eventData.lures.some((w) => w.speciesId === p.speciesId)
			);

			eventData.lures.push(...parsedPkm);
		}
	}

	/**
	 * Parses all inner event sections and returns the aggregated EventBlock.
	 */
	private parseInnerEvent(
		sectionElements: Array<Element>,
		gameMasterPokemon: GameMasterData,
		domain: Array<GameMasterPokemon>,
		isCommunityDay: boolean,
		isRaidDay: boolean,
		title?: string,
		eventStart?: number
	): EventBlock {
		const eventBlock = this.createEmptyEventBlock();

		for (let i = 0; i < sectionElements.length; i++) {
			const sectionElement = sectionElements[i];
			const sectionTitle = sectionElement.children[0];
			const sectionType = sectionTitle.textContent?.trim() ?? '';
			const sectionBodies = Array.from(
				sectionElement.children
			) as Array<HTMLElement>;

			if (!sectionType) {
				continue;
			}

			if (EVENT_SECTION_TYPES.MILESTONES.some((x) => x === sectionType)) {
				eventBlock.milestoneSectionIndex = i;
				eventBlock.milestoneBonuses = parseMilestoneSection(sectionElement);
				continue;
			}

			if (this.isBonusSection(sectionType)) {
				eventBlock.bonusSectionIndex = i;
				eventBlock.bonuses = this.parseBonusContent(sectionElement);
				eventBlock.bonusBlocks = this.parseBonusBlocks(sectionElement);
				continue;
			}

			this.processEventSection(
				sectionType,
				sectionBodies,
				eventBlock,
				gameMasterPokemon,
				domain,
				isCommunityDay,
				isRaidDay,
				title,
				eventStart
			);

			// The same section also has rewards (rare candy, a Lucky Egg…) next to the Pokémon taken from it above: they are kept as
			// formatted blocks, along with the lines of those Pokémon.
			if (sectionType === FEATURED_REWARDS_TITLE) {
				const blocks = sectionBlocks(sectionElement);
				eventBlock.rewardSectionIndex = i;
				eventBlock.rewardBlocks = blocks;
			}
		}

		return eventBlock;
	}

	/**
	 * Extracts bonus lines from a bonus container element.
	 */
	private extractBonusesVisualLines(bonusContainer: Element): Array<string> {
		const bonuses: Array<string> = [];
		let current = '';
		const pushLines = (text: string) => {
			text
				.split('\n')
				.map((line) => line.trim())
				.filter(Boolean)
				.forEach((line) => bonuses.push(line));
		};
		const processNode = (node: Node) => {
			if (node.nodeType === node.ELEMENT_NODE) {
				const el = node as Element;
				if (BLOCK_LEVEL_ELEMENTS.includes(el.tagName)) {
					if (current.trim()) {
						pushLines(current.trim());
						current = '';
					}
					if (el.textContent?.trim()) {
						pushLines(el.textContent.trim());
					}
				} else if (el.tagName === 'BR') {
					if (current.trim()) {
						pushLines(current.trim());
						current = '';
					}
				} else {
					for (const childNode of Array.from(el.childNodes)) {
						processNode(childNode);
					}
				}
			} else if (node.nodeType === node.TEXT_NODE) {
				const text = node.textContent ?? '';
				current += text;
			}
		};
		if (bonusContainer.childNodes) {
			for (const childNode of Array.from(bonusContainer.childNodes)) {
				processNode(childNode);
			}
		}
		if (current.trim()) {
			pushLines(current.trim());
		}
		return bonuses.filter(Boolean);
	}
}

export default PokemonGoSource;

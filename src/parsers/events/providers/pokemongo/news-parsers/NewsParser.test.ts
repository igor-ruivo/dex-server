import { describe, expect, it } from 'vitest';

import PokemonGoNewsParser from './NewsParser';

const DATE = 'December 11, 2026, at 1:00 p.m. to August 31, 2027, at 8:00 p.m.';

const article = (blocks: string) =>
	new PokemonGoNewsParser(
		`<article aria-labelledby="news-title">${blocks}</article>`
	).getSubEvents();
const block = (inside: string, attributes = '--background:lightblue;') =>
	`<div class="_containerBlock_1p4ol_2" style="${attributes}">${inside}</div>`;
const text = (paragraph: string) =>
	`<div class="_size:body_x_1 _markdown_x_1"><p>${paragraph}</p></div>`;

describe('PokemonGoNewsParser.getSubEvents', () => {
	it('reads an event whose text is right inside its block', () => {
		const events = article(block(`<h2>Jet</h2>${text(DATE)}`));
		expect(events.map((e) => [e.subTitle, e.dateString])).toEqual([
			['Jet', DATE],
		]);
	});

	it('reads an event whose text is one container block deeper', () => {
		const events = article(
			block(
				`<h2>Jet</h2>${block(text(DATE), '--background:#ffffff;')}${block(text('More'), '--background:#ffffff;')}`
			)
		);
		expect(events.map((e) => [e.subTitle, e.dateString])).toEqual([
			['Jet', DATE],
		]);
		expect(events[0].getEventBlocks()).toHaveLength(3);
	});

	it('takes a plain white block without a picture for no event', () => {
		expect(article(block(text(DATE), '--background:#ffffff;'))).toEqual([]);
	});
});

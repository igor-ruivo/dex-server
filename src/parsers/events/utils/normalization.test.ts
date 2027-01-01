import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseDateFromString, parseEventDateRange } from './normalization';

const range = (text: string) =>
	parseEventDateRange(text).map(({ start, end }) => [
		new Date(start).toISOString().slice(0, 16),
		new Date(end).toISOString().slice(0, 16),
	]);

// The strings are the ones pokemongo.com publishes: a range inside one year only has the year on its end date.
describe('parseEventDateRange, read in late December', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("gives a start without a year the end date's year", () => {
		expect(
			range(
				'Tuesday, January 5, at 10:00 a.m. to Monday, January 11, 2027, at 8:00 p.m. local time'
			)
		).toEqual([['2027-01-05T10:00', '2027-01-11T20:00']]);
		expect(
			range(
				'Tuesday, January 19, at 10:00 a.m. to Monday, January 25, 2027, at 8:00 p.m. local time'
			)
		).toEqual([['2027-01-19T10:00', '2027-01-25T20:00']]);
		expect(
			range(
				'From Tuesday, January 5, at 10:00 a.m. to Tuesday, February 2, 2027, at 10:00 a.m. local time'
			)
		).toEqual([['2027-01-05T10:00', '2027-02-02T10:00']]);
	});

	it('keeps an event of the current year in it', () => {
		expect(
			range(
				'Tuesday, December 22, at 10:00 a.m. to Monday, December 28, 2026, at 8:00 p.m. local time'
			)
		).toEqual([['2026-12-22T10:00', '2026-12-28T20:00']]);
	});

	it('keeps both years when both are written', () => {
		expect(
			range(
				'Tuesday, December 29, 2026, at 10:00 a.m. to Monday, January 4, 2027, at 8:00 p.m. local time'
			)
		).toEqual([['2026-12-29T10:00', '2027-01-04T20:00']]);
		expect(
			range(
				'December 11, 2026, at 1:00 p.m. to August 31, 2027, at 8:00 p.m. local time'
			)
		).toEqual([['2026-12-11T13:00', '2027-08-31T20:00']]);
	});

	it('starts in the year before when the range crosses New Year', () => {
		expect(
			range(
				'Tuesday, December 29, at 10:00 a.m. to Monday, January 4, 2027, at 8:00 p.m. local time'
			)
		).toEqual([['2026-12-29T10:00', '2027-01-04T20:00']]);
	});

	it('still reads single-day and two-day events', () => {
		expect(
			range('Saturday, January 9, 2027, from 2:00 p.m. to 5:00 p.m. local time')
		).toEqual([['2027-01-09T14:00', '2027-01-09T17:00']]);
		expect(
			range(
				'Saturday, December 12, and Sunday, December 13, 2026, from 2:00 p.m. to 5:00 p.m. local time.'
			)
		).toEqual([
			['2026-12-12T14:00', '2026-12-12T17:00'],
			['2026-12-13T14:00', '2026-12-13T17:00'],
		]);
	});

	it('takes the closest year when none is written', () => {
		expect(
			range(
				'December 26, at 11:00 a.m. to December 27, at 5:00 p.m. local time'
			)
		).toEqual([['2026-12-26T11:00', '2026-12-27T17:00']]);
		expect(
			range('December 29, at 10:00 a.m. to January 4, at 8:00 p.m. local time')
		).toEqual([['2026-12-29T10:00', '2027-01-04T20:00']]);
		expect(
			range(
				'Saturday, January 9, and Sunday, January 10, from 2:00 p.m. to 5:00 p.m. local time'
			)
		).toEqual([
			['2027-01-09T14:00', '2027-01-09T17:00'],
			['2027-01-10T14:00', '2027-01-10T17:00'],
		]);
		expect(parseDateFromString('December 26, at 11:00 am')).toBe(
			Date.UTC(2026, 11, 26, 11)
		);
		expect(parseDateFromString('January 5, at 10:00 am')).toBe(
			Date.UTC(2027, 0, 5, 10)
		);
	});

	it('keeps the time of an end that closes the text with "p.m."', () => {
		expect(
			range('December 11, 2026, at 1:00 p.m. to August 31, 2027, at 8:00 p.m.')
		).toEqual([['2026-12-11T13:00', '2027-08-31T20:00']]);
		expect(
			range('Saturday, January 9, 2027, from 2:00 p.m. to 5:00 p.m.')
		).toEqual([['2027-01-09T14:00', '2027-01-09T17:00']]);
	});

	it('gives an event without hours its whole days', () => {
		expect(range('Saturday, December 19, 2026, all day')).toEqual([
			['2026-12-19T00:00', '2026-12-19T23:59'],
		]);
		expect(range('December 19 to December 21, 2026')).toEqual([
			['2026-12-19T00:00', '2026-12-21T23:59'],
		]);
	});

	it('reads two days with New Year between them, with the year on the second only', () => {
		expect(
			range(
				'Thursday, December 31, and Friday, January 1, 2027, from 2:00 p.m. to 5:00 p.m. local time'
			)
		).toEqual([
			['2026-12-31T14:00', '2026-12-31T17:00'],
			['2027-01-01T14:00', '2027-01-01T17:00'],
		]);
	});

	it('keeps a start more than half a year before its end in the year of the end', () => {
		expect(
			range(
				'January 5, at 10:00 a.m. to August 31, 2027, at 8:00 p.m. local time'
			)
		).toEqual([['2027-01-05T10:00', '2027-08-31T20:00']]);
	});

	it('takes an end without a year for the first such day after the start', () => {
		expect(
			range(
				'December 29, 2026, at 10:00 a.m. to January 4, at 8:00 p.m. local time'
			)
		).toEqual([['2026-12-29T10:00', '2027-01-04T20:00']]);
	});
});

// The same page read again once the new year has begun must give the same dates.
it('reads a range that crossed New Year the same way in January', () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2027-01-02T12:00:00Z'));
	expect(
		range(
			'Tuesday, December 29, at 10:00 a.m. to Monday, January 4, 2027, at 8:00 p.m. local time'
		)
	).toEqual([['2026-12-29T10:00', '2027-01-04T20:00']]);
	expect(
		range('December 29, at 10:00 a.m. to January 4, at 8:00 p.m. local time')
	).toEqual([['2026-12-29T10:00', '2027-01-04T20:00']]);
	vi.useRealTimers();
});

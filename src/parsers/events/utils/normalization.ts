/**
 * Shared normalization utilities for date, string, and Pokémon name normalization.
 * Used by both event and Pokémon pipelines for consistent parsing and matching.
 */
import { MONTHS } from '../config/constants';

const dateWithoutTimezone = (date: string) => {
	return date
		.replaceAll('local time', '')
		.replaceAll('PDT', '')
		.replaceAll('PST', '')
		.replaceAll('EDT', '')
		.replaceAll('EST', '')
		.replaceAll('UTC', '')
		.replaceAll('GMT', '')
		.trim();
};

const dateModifierNormalization = (date: string) => {
	return date
		.trim()
		.replaceAll('  ', ' ')
		.replaceAll(/\u00A0/g, ' ')
		.replaceAll('  ', ' ')
		.replaceAll('a.m.', 'am')
		.replaceAll('A.M.', 'am')
		.replaceAll('p.m.', 'pm')
		.replaceAll('P.M.', 'pm');
};

const stripLeadingFrom = (date: string): string => {
	const trimmed = date.trim();
	if (/^from\s+/i.test(trimmed)) {
		return trimmed.replace(/^from\s+/i, '').trim();
	}
	return trimmed;
};

/**
 * Converts a month name to its index (0-based).
 */
export const toMonthIndex = (month: string): number => {
	return MONTHS.indexOf(month);
};

/**
 * Normalizes a date string for easier parsing (e.g., removes weekday).
 */
export const fixDateString = (dateString: string) =>
	dateString.replace(/(\b[A-Za-z]+), (\d{1,2})/, '$1 $2');

/**
 * Trims noisy text from raw date strings extracted from Pokémon GO HTML.
 * Cuts at the first newline (intro text) and after the last "local time" marker.
 */
export const trimEventDateString = (raw: string): string => {
	let dateString = raw.trim();

	if (dateString.includes('\n')) {
		dateString = dateString.slice(0, dateString.indexOf('\n')).trim();
	}

	const localTimeMarker = 'local time';
	const localTimeIndex = dateString.lastIndexOf(localTimeMarker);
	if (localTimeIndex !== -1) {
		dateString = dateString
			.slice(0, localTimeIndex + localTimeMarker.length)
			.trim();
	}

	return dateString;
};

/**
 * Parses a date range string and returns an array of {start, end} timestamps.
 * Handles multi-day and single-day event formats.
 */
export const parseEventDateRange = (
	date: string
): Array<{ start: number; end: number }> => {
	if (!date) return [];
	// Normalize spaces and time suffixes
	date = dateModifierNormalization(date);
	// Remove trailing period, which is not the one of a "p.m." anymore
	if (date.endsWith('.')) date = date.slice(0, -1);
	date = stripLeadingFrom(dateWithoutTimezone(date));
	// Remove weekday at start
	date = date.replace(/^[A-Za-z]+day,\s*/, '');

	// --- Patch: Normalize hyphens (– or -) to ' to ' for season date strings ---
	if (!date.includes(' to ')) {
		date = date.replace(/[\u2013\u2014\u2012\u2011\u2010-]/g, 'to ');
	}

	// Special handling for multi-day time ranges: handle both old and new formats
	if (
		date.includes(' and ') &&
		date.includes(' from ') &&
		date.includes(' to ')
	) {
		const multiDayMatch =
			/([A-Za-z]+ \d{1,2}),? and (?:[A-Za-z]+day, )?([A-Za-z]+ \d{1,2})(?:, (\d{4}))?,? from (\d{1,2}:\d{2} [ap]m) to (\d{1,2}:\d{2} [ap]m)/i.exec(
				date
			);
		if (
			multiDayMatch?.[1] &&
			multiDayMatch?.[2] &&
			multiDayMatch?.[4] &&
			multiDayMatch?.[5]
		) {
			const startDate = multiDayMatch[1];
			// the year, if there is one, is written after the second day
			const endDate =
				multiDayMatch[2] + (multiDayMatch[3] ? ', ' + multiDayMatch[3] : '');
			const startTime = multiDayMatch[4];
			const endTime = multiDayMatch[5];
			if (startDate && endDate && startTime && endTime) {
				const day2Start = parseDateFromString(endDate + ', at ' + startTime);
				const day2End = parseDateFromString(
					endDate + ', at ' + endTime,
					day2Start
				);
				const day1Start = parseDateFromString(
					startDate + ', at ' + startTime,
					day2Start
				);
				const day1End = parseDateFromString(
					startDate + ', at ' + endTime,
					day1Start
				);
				if (
					!isNaN(day1Start) &&
					!isNaN(day1End) &&
					!isNaN(day2Start) &&
					!isNaN(day2End)
				) {
					return [
						{ start: day1Start, end: day1End },
						{ start: day2Start, end: day2End },
					];
				}
			}
		}
	}

	// Unify "from ... to ..." to "to" format
	if (date.includes(' from ') && date.includes(' to ')) {
		const split = date.split(' to ');
		split[0] = split[0].replace(' from ', ' at ');
		const idx = split[0].indexOf(' at ') + 4;
		split[1] = split[0].substring(0, idx) + split[1];
		date = split.join(' to ');
	}
	// Unify "and ..." to "to" format
	if (date.includes(' and ')) {
		const split = date.split(' and ');
		date = split[0] + ' to ' + split[1];
	}
	// Split on " to "
	const parsedDate = date.split(' to ');
	if (parsedDate.length > 2) return [];
	// Ensure ", at" for easier parsing
	for (let i = 0; i < parsedDate.length; i++) {
		if (!parsedDate[i].includes(', at') && parsedDate[i].includes(' at')) {
			parsedDate[i] = parsedDate[i].replace(' at', ', at');
		}
	}
	// --- Patch: If second part is just a time, prepend date from first part ---
	if (parsedDate.length === 2) {
		const timeOnlyRegex = /^\s*(\d{1,2}:\d{2} [ap]m)\s*$/i;
		if (timeOnlyRegex.test(parsedDate[1].trim())) {
			// Extract date part from first side (before ', at')
			const datePart = parsedDate[0].split(', at')[0];
			parsedDate[1] = datePart + ', at ' + parsedDate[1].trim();
		}
	}

	// A range inside one year has the year on its end only ("January 5, at 10:00 am to January 11, 2027, at 8:00 pm"): the start is the
	// last such day before the end, whatever year the page is read in. That is the year before when the range crosses New Year. In the same
	// way, an end without a year is the first such day after the start.
	const endText = parsedDate[1] ? parsedDate[1] : parsedDate[0];
	let start: number, end: number;
	if (yearIn(endText) !== undefined) {
		end = parseDateFromString(endText);
		start = parseDateFromString(parsedDate[0], end);
		if (yearIn(parsedDate[0]) === undefined && start > end) {
			start = addYears(start, -1);
		}
	} else {
		start = parseDateFromString(parsedDate[0]);
		end = parseDateFromString(endText, start);
		if (end < start) end = addYears(end, 1);
	}
	if (isNaN(start) || isNaN(end)) return [];
	// "Saturday, December 19, 2026, all day": without hours, it lasts until the last minute of its last day
	if (!/\d{1,2}:\d{2} [ap]m/i.test(endText)) {
		end += (23 * 60 + 59) * 60 * 1000;
	}
	return [{ start, end }];
};

/** The year written in a date ("January 11, 2027, at 8:00 pm"), if there is one. */
const yearIn = (side: string): number | undefined => {
	const match = /, (\d{4})/.exec(side);
	return match ? Number(match[1]) : undefined;
};

/** The same day and time, so many years later (or earlier). */
const addYears = (moment: number, years: number): number => {
	const date = new Date(moment);
	return date.setUTCFullYear(date.getUTCFullYear() + years);
};

/**
 * A date with no year written in it is of the year that brings it the closest to `near`: in late December, "January 5" is of the year
 * that is about to begin, and in early January, "December 29" is of the one that has just ended.
 */
export const parseDateFromString = (side: string, near = Date.now()) => {
	if (!side || typeof side !== 'string') return NaN;
	side = fixDateString(stripLeadingFrom(side));
	side = side.replace(/^[A-Za-z]+day,\s*/, '');
	const writtenYear = yearIn(side);
	if (writtenYear !== undefined) {
		side = side.replace(', ' + writtenYear, '');
	}
	let timeMatch = /, at (\d{1,2}):(\d{2}) ([ap]m)/i.exec(side);
	let hour = 0,
		minute = 0;
	if (timeMatch) {
		hour = Number(timeMatch[1]);
		minute = Number(timeMatch[2]);
		const ampm = timeMatch[3].toLowerCase();
		if (ampm === 'pm' && hour !== 12) hour += 12;
		if (ampm === 'am' && hour === 12) hour = 0;
	} else {
		timeMatch = /(\d{1,2}):(\d{2}) ([ap]m)/i.exec(side);
		if (timeMatch) {
			hour = Number(timeMatch[1]);
			minute = Number(timeMatch[2]);
			const ampm = timeMatch[3].toLowerCase();
			if (ampm === 'pm' && hour !== 12) hour += 12;
			if (ampm === 'am' && hour === 12) hour = 0;
		}
	}
	const datePart = side.split(', at')[0];
	const month = datePart.trim().split(' ')[0];
	const day = datePart.trim().split(' ')[1]?.replace(',', '');
	const monthIdx = toMonthIndex(month);
	if (monthIdx === -1 || !day) return NaN;
	const inYear = (year: number) =>
		Date.UTC(year, monthIdx, Number(day), hour, minute);
	if (writtenYear !== undefined) return inYear(writtenYear);
	const year = new Date(near).getUTCFullYear();
	return [year - 1, year, year + 1]
		.map(inYear)
		.reduce((best, moment) =>
			Math.abs(moment - near) < Math.abs(best - near) ? moment : best
		);
};

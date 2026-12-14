import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { BacklogConfig } from './types.ts';

export type Item = Record<string, unknown>;

/** Every item in the source, unfiltered. Only `jsonl` exists; a new kind is a new case here. */
export const readItems = (config: BacklogConfig, read = (p: string) => readFileSync(p, 'utf8')): Item[] =>
	read(config.path)
		.split('\n')
		.filter((l) => l.trim())
		.map((l) => JSON.parse(l) as Item);

/** The ranked backlog, led by the latest review's picks when the config names a review folder. */
export function loadBacklog(config: BacklogConfig, read = (p: string) => readFileSync(p, 'utf8')): Item[] {
	const review = config.picks && latestReview(config.picks.dir);
	return rank(config, readItems(config, read), review ? picks(read(review), config.picks?.heading ?? '') : []);
}

/** The newest `.md` file in a folder, by modification time. */
export function latestReview(dir: string): string | undefined {
	return readdirSync(dir)
		.filter((f) => f.endsWith('.md'))
		.map((f) => ({ path: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
		.toSorted((a, b) => b.mtime - a.mtime)[0]?.path;
}

/**
 * Issue ids in the numbered list under `## <heading>`, in order. A bare number after an id takes
 * its prefix, so "LOC-1214, 1212" reads as LOC-1214 and LOC-1212.
 */
export function picks(markdown: string, heading: string): string[] {
	const section = markdown.split(/^## /m).find((s) => s.startsWith(`${heading}\n`)) ?? '';
	const ids: string[] = [];
	for (const line of section.split('\n').filter((l) => /^\d+\.\s/.test(l))) {
		let prefix = '';
		// An id, or a bare number of 2+ digits listed after one (", 1212", " and 1213"), so "and 2 h" isn't an id.
		for (const [, key, num, bare] of line.matchAll(/\b([A-Z]+)-(\d+)\b|(?<=(?:, | and | then ))(\d{2,})\b/g)) {
			if (key) prefix = key;
			if (prefix) ids.push(`${prefix}-${num ?? bare}`);
		}
	}
	return [...new Set(ids)];
}

export function rank(config: BacklogConfig, items: Item[], picked: string[] = []): Item[] {
	const wanted = items.filter((item) =>
		Object.entries(config.where).every(([key, values]) => values.includes(item[key] as string | number | boolean | null))
	);
	const keyOf = (item: Item, field: string, order?: string[]) => {
		const value = item[field];
		if (order) {
			const at = order.indexOf(String(value));
			return at < 0 ? order.length : at;
		}
		return typeof value === 'number' ? value : Number.POSITIVE_INFINITY;
	};
	// Stable sort keeps the source's own order inside equal keys.
	const pickAt = (item: Item) => {
		const at = picked.indexOf(String(item[config.idField]));
		return at < 0 ? picked.length : at;
	};
	return wanted.toSorted((a, b) => {
		const byPick = pickAt(a) - pickAt(b);
		if (byPick) return byPick;
		for (const { field, order } of config.rankBy) {
			const diff = keyOf(a, field, order) - keyOf(b, field, order);
			if (diff) return diff;
		}
		return 0;
	});
}

/** Fills `{{field}}` placeholders. A missing field becomes an empty string, never "undefined". */
export const fill = (template: string, values: Record<string, unknown>): string =>
	template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
		const value = values[key];
		if (value === undefined || value === null) return '';
		return typeof value === 'object' ? JSON.stringify(value) : String(value);
	});

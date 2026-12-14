import { readFileSync } from 'node:fs';
import type { BacklogConfig } from './types.ts';

export type Item = Record<string, unknown>;

/** A backlog source returns ranked items. Only `jsonl` exists; a new kind is a new case here. */
export function loadBacklog(config: BacklogConfig, read = (p: string) => readFileSync(p, 'utf8')): Item[] {
	const items = read(config.path)
		.split('\n')
		.filter((l) => l.trim())
		.map((l) => JSON.parse(l) as Item);
	return rank(config, items);
}

export function rank(config: BacklogConfig, items: Item[]): Item[] {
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
	return wanted.toSorted((a, b) => {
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

import { describe, expect, it } from 'vitest';
import { fitHour, forecast, matchFilters, readFilters } from '../src/ci.ts';
import { config } from './helpers.ts';

const workflow = `
jobs:
  changes:
    steps:
      - uses: actions/checkout@v4
      - uses: dorny/paths-filter@abc
        with:
          filters: &filters |
            shared: &shared
              - 'Cargo.lock'
            rust:
              - *shared
              - 'crates/**'
              - '!crates/**/*.md'
            web:
              - added|modified: 'apps/web/**'
  again:
    steps:
      - uses: dorny/paths-filter@abc
        with:
          filters: |
            docs:
              - 'docs/**'
`;

describe('ci forecast', () => {
	const filters = readFilters(workflow);

	it('reads every paths-filter step, aliases and status keys included', () => {
		expect(filters.get('rust')).toEqual(['Cargo.lock', 'crates/**', '!crates/**/*.md']);
		expect(filters.get('web')).toEqual(['apps/web/**']);
		expect(filters.get('docs')).toEqual(['docs/**']);
		expect(readFilters('name: none').size).toBe(0);
	});

	it('matches changed files, honoring excludes', () => {
		expect(matchFilters(filters, ['crates/a/README.md'])).toEqual([]);
		expect(matchFilters(filters, ['crates/a/src/lib.rs', 'apps/web/x.ts'])).toEqual(['rust', 'web']);
		expect(matchFilters(filters, ['Cargo.lock'])).toEqual(['shared', 'rust']);
	});

	it('costs the run and names the risks the filters carry', () => {
		const result = forecast(config(), filters, ['crates/a/src/lib.rs', 'apps/web/x.ts']);
		expect(result).toEqual({ filters: ['rust', 'web'], jobs: 11, poolHours: 0.08, risks: ['coverage'] });
	});

	it('fits runs into the hour in order and leaves the rest', () => {
		const c = config({ actions: { concurrentJobs: 20, jobsPerFullRun: 10, fullRunsPerHour: 2 } });
		expect(fitHour(c, [{ id: 'a', jobs: 12 }, { id: 'b', jobs: 10 }, { id: 'c', jobs: 8 }])).toEqual({ now: ['a', 'c'], later: ['b'] });
		expect(fitHour(c, [{ id: 'a', jobs: 5 }], 18).later).toEqual(['a']);
	});
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['test/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['src/**/*.ts'],
			// cli.ts is argument wiring, covered by test/cli.test.ts running it as a process; types.ts has no code.
			exclude: ['src/cli.ts', 'src/types.ts'],
			thresholds: { statements: 98, branches: 91, functions: 99, lines: 99 },
		},
	},
});

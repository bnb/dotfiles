import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['test/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['src/**/*.ts'],
			// cli.ts is argument wiring, covered by test/cli.test.ts running it as a process; types.ts has no code.
			exclude: ['src/cli.ts', 'src/types.ts'],
			thresholds: { statements: 99, branches: 92, functions: 99, lines: 99.5 },
		},
	},
});

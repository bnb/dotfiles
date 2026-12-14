// The one Linear read preflight makes: an issue's children and their states (lesson 163).

const QUERY = 'query($id: String!) { issue(id: $id) { children { nodes { identifier state { type } } } } }';
const DONE = new Set(['completed', 'canceled']);

interface Reply {
	data?: { issue?: { children: { nodes: Array<{ identifier: string; state: { type: string } }> } } | null };
	errors?: Array<{ message: string }>;
}

/**
 * Open children per issue id, so a closing keyword on an umbrella issue can be refused. The key is
 * sent only in the Authorization header and never appears in an error.
 */
export function linearClient(key: string, fetchFn: typeof fetch = fetch) {
	return async (ids: string[]): Promise<Map<string, string[]>> => {
		const open = new Map<string, string[]>();
		for (const id of ids) {
			const res = await fetchFn('https://api.linear.app/graphql', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Authorization: key },
				body: JSON.stringify({ query: QUERY, variables: { id } }),
			});
			const reply = (await res.json()) as Reply;
			const issue = reply.data?.issue;
			if (!res.ok || !issue) throw new Error(`Linear ${id}: ${res.status} ${reply.errors?.map((e) => e.message).join('; ') ?? 'no issue'}`);
			open.set(
				id,
				issue.children.nodes.filter((c) => !DONE.has(c.state.type)).map((c) => c.identifier)
			);
		}
		return open;
	};
}

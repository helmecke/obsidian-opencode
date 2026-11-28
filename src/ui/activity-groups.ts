export type ActivityPhase = 'explore' | 'edit' | 'run' | 'other';

const exploreTools = new Set(['read', 'grep', 'glob', 'list', 'skill', 'lsp',
	'codesearch', 'webfetch', 'websearch']);
const editTools = new Set(['edit', 'multiedit', 'write', 'patch']);
const runTools = new Set(['shell', 'bash']);
const standaloneTools = new Set(['task', 'subagent', 'question']);
const noteTools = new Set(['todowrite', 'todoread']);
const knownTools = new Set([...exploreTools, ...editTools, ...runTools, ...standaloneTools, ...noteTools]);

export function normalizeToolName(name: string): string {
	const lower = name.trim().toLowerCase();
	const leaf = lower.split(/::|[/. :]|__/).at(-1) ?? lower;
	if (knownTools.has(leaf)) return leaf;
	// MCP also exposes names as mcp_<server>_<tool>.
	const mcp = /^mcp_.+_([a-z]+)$/.exec(lower);
	return mcp?.[1] && knownTools.has(mcp[1]) ? mcp[1] : lower;
}

export function classifyTool(name: string): { name: string; phase: ActivityPhase | 'standalone'; counted: boolean } {
	const normalized = normalizeToolName(name);
	if (standaloneTools.has(normalized)) return { name: normalized, phase: 'standalone', counted: false };
	const phase = exploreTools.has(normalized) ? 'explore' : editTools.has(normalized) ? 'edit'
		: runTools.has(normalized) ? 'run' : 'other';
	return { name: normalized, phase, counted: !noteTools.has(normalized) };
}

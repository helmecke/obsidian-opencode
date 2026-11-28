import type { SessionMessageAssistantTool } from '@opencode/client';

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

export type ActivityPart = { type: 'tool'; tool: SessionMessageAssistantTool } | { type: 'reasoning' | 'boundary' };

interface ActivityRun<T> {
	phase: ActivityPhase;
	parts: T[];
}

export type ActivitySegment<T> = { type: 'group'; run: ActivityRun<T> } | { type: 'part'; part: T };

export function segmentActivity<T extends ActivityPart>(parts: readonly T[], live: boolean): ActivitySegment<T>[] {
	const segments: ActivitySegment<T>[] = [];
	let runs: ActivityRun<T>[] = [];
	const flush = (liveTail = false) => {
		for (let index = 0; index < runs.length; index++) {
			const run = runs[index]!;
			const next = runs[index + 1];
			const previous = segments.at(-1);
			if (run.phase === 'explore' && run.parts.filter((part) =>
				part.type === 'tool' && classifyTool(part.tool.name).phase === 'explore').length <= 5) {
				if (next?.phase === 'edit') {
					next.parts = [...run.parts, ...next.parts];
					continue;
				}
				if (!(liveTail && !next) && previous?.type === 'group'
					&& (previous.run.phase === 'edit' || previous.run.phase === 'run')) {
					previous.run.parts.push(...run.parts);
					continue;
				}
			}
			if (previous?.type === 'group' && previous.run.phase === run.phase) previous.run.parts.push(...run.parts);
			else segments.push({ type: 'group', run });
		}
		runs = [];
	};

	for (const part of parts) {
		const last = runs.at(-1);
		if (part.type === 'reasoning' && last) {
			last.parts.push(part);
			continue;
		}
		const phase = part.type === 'tool' ? classifyTool(part.tool.name).phase : 'standalone';
		if (phase === 'standalone') {
			flush();
			segments.push({ type: 'part', part });
		} else if (last && (phase === last.phase || phase === 'other')) {
			last.parts.push(part);
		} else {
			runs.push({ phase, parts: [part] });
		}
	}
	flush(live);
	return segments;
}

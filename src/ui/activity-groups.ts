import type { SessionMessageAssistantTool } from '@opencode/client';
import { changedToolFiles, toolInputPath } from './tool-file-facts';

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

export interface ActivitySummary {
	phase: ActivityPhase;
	rows: number;
	hasHeader: boolean;
	line: { text: string; error?: boolean }[];
}

function quantity(count: number, singular: string, plural = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : plural}`;
}

export function summarizeActivity(run: ActivityRun<ActivityPart>): ActivitySummary {
	const changed = new Set<string>();
	const read = new Set<string>();
	let additions = 0;
	let deletions = 0;
	let completeDiff = true;
	let failed = 0;
	let commands = 0;
	let calls = 0;
	let explored = false;
	let web = false;
	for (const part of run.parts) {
		if (part.type !== 'tool') continue;
		calls++;
		const { name, phase, counted } = classifyTool(part.tool.name);
		const { state } = part.tool;
		if (state.status === 'error') failed++;
		if (phase === 'edit' && state.status === 'completed') {
			for (const file of changedToolFiles(state)) {
				if (file.path) changed.add(file.path);
				if (file.path && file.counts) {
					additions += file.counts.additions;
					deletions += file.counts.deletions;
				} else completeDiff = false;
			}
		} else if (phase === 'explore') {
			explored = true;
			web ||= name === 'webfetch' || name === 'websearch';
			const path = name === 'read' ? toolInputPath(state) : undefined;
			if (path) read.add(path);
		} else if (counted && phase !== 'edit') commands++;
	}
	const line: ActivitySummary['line'] = [];
	if (changed.size) {
		const stats = completeDiff ? ` (+${additions} −${deletions})` : '';
		line.push({ text: `${quantity(changed.size, 'file changed', 'files changed')}${stats}` });
	}
	if (failed) line.push({ text: `${failed} failed`, error: true });
	if (commands) line.push({ text: quantity(commands, 'command run', 'commands run') });
	if (read.size) line.push({ text: quantity(read.size, 'file read', 'files read') });
	else if (explored) line.push({ text: 'explored' });
	if (web) line.push({ text: 'searched the web' });
	if (!line.length) line.push({ text: quantity(calls, 'step') });
	const phase = changed.size ? 'edit' : commands ? 'run' : explored ? 'explore' : run.phase;
	return { phase, rows: run.parts.length, hasHeader: run.parts.length > 1, line };
}

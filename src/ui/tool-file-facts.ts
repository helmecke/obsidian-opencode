import { posix, win32 } from 'node:path';
import type { SessionMessageAssistantTool } from '@opencode/client';

type ToolState = SessionMessageAssistantTool['state'];
export type LineCounts = { additions: number; deletions: number };

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function normalizedPath(value: unknown): string | undefined {
	if (typeof value !== 'string' || !value.trim()) return undefined;
	if (/^[a-z]:|^[/\\]{2}/i.test(value)) return win32.normalize(value).replace(/\\/g, '/').toLowerCase();
	return posix.normalize(value.replace(/\\/g, '/'));
}

function pathOf(value: unknown): string | undefined {
	const item = record(value);
	return normalizedPath(item?.file ?? item?.filePath ?? item?.filepath ?? item?.path ?? item?.relativePath);
}

export function toolInputPath(state: ToolState): string | undefined {
	if (state.status !== 'streaming') return pathOf(state.input);
	try {
		return pathOf(JSON.parse(state.input));
	} catch {
		return undefined;
	}
}

/** Count only complete unified hunks; headers and truncated/binary patches are not edits. */
function countPatch(patch: string): LineCounts | undefined {
	const counts = { additions: 0, deletions: 0 };
	let oldRemaining = 0;
	let newRemaining = 0;
	let sawHunk = false;
	for (const line of patch.split(/\r?\n/)) {
		const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
		if (hunk) {
			if (oldRemaining || newRemaining) return undefined;
			sawHunk = true;
			oldRemaining = Number(hunk[1] ?? 1);
			newRemaining = Number(hunk[2] ?? 1);
		} else if (oldRemaining || newRemaining) {
			if (line.startsWith('\\ No newline at end of file')) continue;
			if (line.startsWith('+')) { counts.additions++; newRemaining--; }
			else if (line.startsWith('-')) { counts.deletions++; oldRemaining--; }
			else if (line.startsWith(' ')) { oldRemaining--; newRemaining--; }
			else return undefined;
			if (oldRemaining < 0 || newRemaining < 0) return undefined;
		}
	}
	return sawHunk && !oldRemaining && !newRemaining ? counts : undefined;
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function changedToolFiles(state: Extract<ToolState, { status: 'completed' }>):
	{ path?: string; counts?: LineCounts }[] {
	const metadata = state.metadata;
	const inputPath = toolInputPath(state);
	const files: readonly unknown[] = Array.isArray(metadata?.files) && metadata.files.length
		? metadata.files : [metadata?.filediff];
	return files.map((value) => {
		const diff = record(value);
		const path = pathOf(diff) ?? (files.length === 1 ? inputPath : undefined);
		if (isCount(diff?.additions) && isCount(diff?.deletions)) {
			return { path, counts: { additions: diff.additions, deletions: diff.deletions } };
		}
		const patch = diff?.patch;
		return { path, counts: diff?.more !== true && typeof patch === 'string' ? countPatch(patch) : undefined };
	});
}

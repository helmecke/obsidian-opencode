import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/ui/activity-groups.ts'], bundle: true,
	format: 'cjs', platform: 'node', write: false });
const module = { exports: {} };
compileFunction(bundle.outputFiles[0].text, ['require', 'module', 'exports'])(
	createRequire(import.meta.url), module, module.exports);
const { classifyTool, segmentActivity, summarizeActivity } = module.exports;

test('tool classification recognizes aliases, MCP namespace and standalone calls', () => {
	for (const name of ['bash', 'SHELL', 'mcp__host__bash']) assert.equal(classifyTool(name).phase, 'run');
	for (const name of ['task', 'subagent', 'question']) assert.equal(classifyTool(name).phase, 'standalone');
	assert.deepEqual(classifyTool('MCP.Files.Read'), { name: 'read', phase: 'explore', counted: true });
	assert.deepEqual(classifyTool('mcp_server_write'), { name: 'write', phase: 'edit', counted: true });
	assert.deepEqual(classifyTool('mcp__server__unknown'), { name: 'mcp__server__unknown', phase: 'other', counted: true });
	for (const name of ['todowrite', 'todoread']) assert.deepEqual(classifyTool(name), { name, phase: 'other', counted: false });
});

const call = (name, id = name) => ({ type: 'tool', id, tool: { name } });
const boundary = (id) => ({ type: 'boundary', id });
const shape = (parts, live = false) => segmentActivity(parts, live).map((segment) => segment.type === 'part'
	? segment.part.id : [segment.run.phase, ...segment.run.parts.map(({ id }) => id)]);

test('same-phase neighbours and other tools group without crossing standalone or non-tool parts', () => {
	assert.deepEqual(shape([call('read'), call('grep'), call('unknown'), boundary('text'), call('glob'),
		call('task'), call('bash'), call('subagent'), call('shell'), call('question'), call('bash'),
		boundary('non-tool'), call('unknown')]), [
		['explore', 'read', 'grep', 'unknown'], 'text', ['explore', 'glob'], 'task', ['run', 'bash'],
		'subagent', ['run', 'shell'], 'question', ['run', 'bash'], 'non-tool', ['other', 'unknown'],
	]);
});

test('short look-ups absorb into edits or preceding work, remerging while preserving order', () => {
	assert.deepEqual(shape([call('read'), call('edit'), call('glob'), call('write'), call('list'),
		call('shell'), call('grep')]), [
		['edit', 'read', 'edit', 'glob', 'write', 'list'], ['run', 'shell', 'grep'],
	]);
	assert.deepEqual(shape([call('shell'), call('read'), call('bash')]), [['run', 'shell', 'read', 'bash']]);
	assert.deepEqual(shape([call('read'), call('shell')]), [['explore', 'read'], ['run', 'shell']]);
	assert.deepEqual(shape([call('edit'), call('read')], true), [['edit', 'edit'], ['explore', 'read']]);
	assert.deepEqual(shape([call('edit'), call('read'), boundary('text')], true), [['edit', 'edit', 'read'], 'text']);
	const reads = Array.from({ length: 6 }, (_, index) => call('read', index));
	assert.deepEqual(shape([...reads, call('edit')]), [['explore', 0, 1, 2, 3, 4, 5], ['edit', 'edit']]);
	assert.deepEqual(shape([...reads.slice(1), call('edit')], true), [['edit', 1, 2, 3, 4, 5, 'edit']]);
});

const result = (name, input = {}, metadata, status = 'completed') =>
	({ type: 'tool', tool: { name, state: { input, metadata, status } } });
const summarize = (parts) => summarizeActivity(segmentActivity(parts, false)[0].run);
const line = (parts) => summarize(parts).line.map(({ text }) => text);

test('summary counts unique files but sums each completed edit, orders labels and flags failed calls', () => {
	const parts = [
		result('read', { path: 'notes/a.md' }), result('read', { filePath: './notes\\a.md' }),
		result('read', { path: 'notes/b.md' }), result('websearch'), result('grep'),
		result('edit', { path: 'notes/a.md' }, { filediff: { file: 'notes/a.md', additions: 2, deletions: 1 } }),
		result('patch', {}, { files: [{ filePath: 'notes/a.md', additions: 1, deletions: 1 },
			{ path: 'notes/b.md', patch: '--- a\n+++ b\n@@ -1 +1,2 @@\n-old\n++++looks like a header\n+new\n' }] }),
		result('unknown', {}, {}, 'error'), result('other'), result('todowrite'),
	];
	const summary = summarize(parts);
	assert.deepEqual(summary, { phase: 'edit', rows: 10, hasHeader: true, line: [
		{ text: '2 files changed (+5 −3)' }, { text: '1 failed', error: true },
		{ text: '2 commands run' }, { text: '2 files read' }, { text: 'searched the web' },
	] });
	assert.deepEqual(summarize([result('read', { path: 'a.md' })]), {
		phase: 'explore', rows: 1, hasHeader: false, line: [{ text: '1 file read' }],
	});
	assert.deepEqual(line([result('shell')]), ['1 command run']);
	assert.deepEqual(line([result('grep'), result('webfetch')]), ['explored', 'searched the web']);
	assert.deepEqual(line([result('todowrite'), result('todoread')]), ['2 steps']);
});

test('incomplete diff data withholds the whole total and keeps the changed-file count', () => {
	const edit = result('multiedit', { filePath: 'a.md' },
		{ filediff: { additions: 0, deletions: 0 } });
	assert.deepEqual(line([edit]), ['1 file changed (+0 −0)']);
	for (const incomplete of [
		result('write', { filePath: 'b.md' }),
		result('patch', {}, { files: [{ file: 'b.md', deletions: 0 }] }),
		result('patch', {}, { files: [{ file: 'b.md', patch: '@@ -1 +1,3 @@\n-old\n+new' }] }),
	]) assert.deepEqual(line([edit, incomplete]), ['2 files changed']);
	assert.deepEqual(line([edit, result('edit', { path: 'b.md' }, {}, 'running')]), ['1 file changed (+0 −0)']);
});

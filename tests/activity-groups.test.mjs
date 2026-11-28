import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/ui/activity-groups.ts'], bundle: true,
	format: 'esm', platform: 'node', write: false });
const { classifyTool, segmentActivity } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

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

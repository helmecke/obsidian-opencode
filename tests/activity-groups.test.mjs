import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/ui/activity-groups.ts'], bundle: true,
	format: 'esm', platform: 'node', write: false });
const { classifyTool } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('tool classification recognizes aliases, MCP namespace and standalone calls', () => {
	for (const name of ['bash', 'SHELL', 'mcp__host__bash']) assert.equal(classifyTool(name).phase, 'run');
	for (const name of ['task', 'subagent', 'question']) assert.equal(classifyTool(name).phase, 'standalone');
	assert.deepEqual(classifyTool('MCP.Files.Read'), { name: 'read', phase: 'explore', counted: true });
	assert.deepEqual(classifyTool('mcp_server_write'), { name: 'write', phase: 'edit', counted: true });
	assert.deepEqual(classifyTool('mcp__server__unknown'), { name: 'mcp__server__unknown', phase: 'other', counted: true });
	for (const name of ['todowrite', 'todoread']) assert.deepEqual(classifyTool(name), { name, phase: 'other', counted: false });
});

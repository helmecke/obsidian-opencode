import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';
import { createObsidian, click, installDom, keydown } from './dom-helper.mjs';

installDom();
const bundle = await build({ entryPoints: ['src/ui/conversation.ts'], bundle: true,
	format: 'cjs', platform: 'node', external: ['obsidian'], write: false });
const module = { exports: {} };
const obsidian = createObsidian({});
compileFunction(bundle.outputFiles[0].text, ['require', 'module', 'exports'])(
	(name) => name === 'obsidian' ? obsidian : createRequire(import.meta.url)(name), module, module.exports);
const { ConversationRenderer } = module.exports;

const container = () => document.createElement('div');
const text = (value) => [{ type: 'text', text: value }];
const reasoning = (value) => ({ type: 'reasoning', text: value });
const tool = (id, input = { filePath: 'Notes/Example.md' }) => ({ type: 'tool', id, name: 'read', executed: true,
	state: { status: 'running', input, metadata: {} }, time: { created: 10 } });
const user = (id, value) => ({ id, type: 'user', text: value, time: { created: 0 } });
const synthetic = (id, value, metadata, description) =>
	({ id, type: 'synthetic', text: value, metadata, description, time: { created: 0 } });
const assistant = (id, content, time, model = { providerID: 'openai', id: 'gpt-5' }, agent = 'build') =>
	({ id, type: 'assistant', agent, model, time, content });

function createMarkdown(parent) {
	const el = parent.createDiv({ cls: 'opencode-markdown markdown-rendered' });
	return {
		set(value) { el.setText(value); },
		dispose() { el.empty(); },
	};
}

function renderer(target, options = {}) {
	return new ConversationRenderer(target, { createMarkdown, ...options });
}

test('streamed grouping keeps existing roots, their listeners, order and the open disclosure', () => {
	const target = container();
	const view = renderer(target);
	const edit = (id) => ({ ...tool(id, { filePath: `${id}.md` }), name: 'edit' });
	const first = edit('edit-one');
	const second = edit('edit-two');
	view.render([assistant('a1', [first, second], { created: 0 })]);
	const group = target.querySelector('details.opencode-activity-group');
	const inner = group.querySelector('.opencode-activity-group-body');
	const initial = Array.from(inner.children);
	const detail = initial[0].querySelector('details');
	detail.open = true;
	group.open = true;
	let clicks = 0;
	detail.querySelector('summary').addEventListener('click', () => clicks++);

	view.render([assistant('a1', [tool('lookup'), first, { ...second, time: { created: 10, ran: 20 } }, edit('edit-three')],
		{ created: 0 })]);
	assert.equal(target.querySelector('.opencode-activity-group'), group);
	assert.equal(group.open, true);
	assert.deepEqual(Array.from(inner.children).slice(1, 3), initial);
	assert.deepEqual(Array.from(inner.querySelectorAll('.opencode-tool-name'), (name) => name.textContent),
		['read', 'edit', 'edit', 'edit']);
	assert.equal(detail.open, true);
	click(detail.querySelector('summary'));
	assert.equal(clicks, 1);
	assert.equal(detail.open, false);
});

test('only multi-row groups get a named native summary and a decorative phase icon', () => {
	for (const [name, icon, label] of [
		['read', 'search', '2 files read'],
		['edit', 'file-diff', '2 files changed'],
		['shell', 'terminal', '2 commands run'],
		['todoread', 'wrench', '2 steps'],
	]) {
		const target = container();
		const view = renderer(target);
		const call = (id) => ({ ...tool(id), name,
			state: { status: 'completed', input: { path: `${id}.md` }, content: [] } });
		view.render([assistant('a1', [call('one')], { created: 0 })]);
		const bare = target.querySelector('.opencode-message-body-assistant > .opencode-part-tool');
		assert.ok(bare);
		assert.equal(target.querySelector('.opencode-activity-group'), null);
		view.render([assistant('a1', [call('one'), call('two')], { created: 0, completed: 30 })]);
		const summary = target.querySelector('details.opencode-activity-group > summary.opencode-disclosure-summary');
		assert.equal(summary.textContent, label);
		assert.equal(summary.hasAttribute('aria-label'), false, 'The native accessible name comes from the line');
		assert.ok(summary.querySelector(`[aria-hidden="true"] .opencode-disclosure-glyph .lucide-${icon}`));
		assert.ok(summary.querySelector('[aria-hidden="true"] .opencode-disclosure-chevron .lucide-chevron-right'));
		assert.equal(target.querySelector('.opencode-activity-group-body > .opencode-part-tool'), bare);
		click(summary);
		assert.equal(summary.parentElement.open, true);
	}
});

test('the live group keeps seven rows, pauses the slice and restores all rows on settling', () => {
	const target = container();
	let reading = false;
	const view = renderer(target, { isReadingActivity: () => reading });
	const calls = Array.from({ length: 11 }, (_, index) => tool(`read-${index}`, { path: `note-${index}` }));
	const render = (count, completed) => view.render([assistant('a1', calls.slice(0, count), { created: 0, completed })]);
	render(8);
	const group = target.querySelector('details.opencode-activity-group');
	const shown = () => Array.from(group.querySelectorAll('.opencode-tool-preview'), (preview) => preview.textContent);
	assert.equal(group.open, true);
	assert.equal(group.querySelector('summary').textContent, '8 files read');
	assert.deepEqual(shown(), calls.slice(1, 8).map(({ state }) => state.input.path));
	const original = group.querySelector('.opencode-part-tool');
	reading = true;
	render(10);
	assert.equal(group.querySelector('summary').textContent, '10 files read');
	assert.deepEqual(shown(), calls.slice(1, 8).map(({ state }) => state.input.path));
	assert.equal(group.querySelector('.opencode-part-tool'), original);
	reading = false;
	render(11);
	assert.deepEqual(shown(), calls.slice(4).map(({ state }) => state.input.path));
	render(11, 20);
	assert.equal(group.open, false);
	assert.deepEqual(shown(), calls.map(({ state }) => state.input.path));
	assert.equal(group.querySelectorAll('.opencode-part-tool')[1], original);
});

test('only the newest group is live and an explicitly opened group stays open on completion', () => {
	const target = container();
	const view = renderer(target);
	const read = Array.from({ length: 9 }, (_, index) => tool(`read-${index}`));
	const shell = Array.from({ length: 9 }, (_, index) => ({ ...tool(`shell-${index}`), name: 'bash' }));
	const render = (completed) => view.render([assistant('a1', [...read, ...shell], { created: 0, completed })]);
	render();
	const [first, last] = target.querySelectorAll('details.opencode-activity-group');
	assert.equal(first.open, false);
	assert.equal(first.querySelectorAll('.opencode-part-tool').length, 9);
	assert.equal(last.open, true);
	assert.equal(last.querySelectorAll('.opencode-part-tool').length, 7);
	const summary = last.querySelector('summary');
	click(summary);
	assert.equal(last.open, false);
	render();
	assert.equal(last.open, false, 'The reader can close a live group');
	click(summary);
	render(20);
	assert.equal(last.open, true);
	assert.equal(last.querySelectorAll('.opencode-part-tool').length, 9);
});

test('a paused slice follows live rows when the containing group is merged into another disclosure', () => {
	const target = container();
	let pausedGroup;
	const view = renderer(target, { isReadingActivity: (group) => group === pausedGroup });
	const edits = Array.from({ length: 7 }, (_, index) => ({ ...tool(`edit-${index}`), name: 'edit' }));
	const reads = Array.from({ length: 5 }, (_, index) => tool(`read-${index}`, { filePath: `read-${index}` }));
	const render = (parts) => view.render([assistant('a1', parts, { created: 0 })]);
	render([...edits, ...reads]);
	const [earlier, live] = target.querySelectorAll('.opencode-activity-group');
	const originalRows = Array.from(live.querySelector('.opencode-activity-group-body').children);
	pausedGroup = live;
	render([...edits, ...reads, { ...tool('another'), name: 'edit' }]);
	assert.equal(target.querySelector('.opencode-activity-group'), earlier);
	assert.equal(earlier.open, true);
	const body = earlier.querySelector('.opencode-activity-group-body');
	assert.deepEqual(Array.from(body.children), originalRows);
	pausedGroup = undefined;
	view.resumeLiveWindows();
	assert.equal(body.children.length, 7);
	assert.equal(body.children[1], originalRows[0]);
});

test('a failure updates the activity line and preserves row details without opening a settled group', () => {
	const target = container();
	const view = renderer(target);
	const bash = { ...tool('one', { command: 'one' }), name: 'bash' };
	const failed = { ...tool('two', { command: 'two' }), name: 'shell',
		state: { status: 'error', input: { command: 'two' }, error: { message: 'No such file' } } };
	const render = (second, completed) => view.render([assistant('a1', [bash, second], { created: 0, completed })]);
	render({ ...failed, state: bash.state });
	const group = target.querySelector('.opencode-activity-group');
	assert.equal(group.open, true);
	render(failed);
	assert.equal(group.open, true, 'A live failure does not close its group');
	const summary = group.querySelector('summary');
	assert.equal(summary.textContent, '1 failed · 2 commands run');
	assert.equal(summary.querySelector('.opencode-activity-group-failed').textContent, '1 failed');
	render(failed, 20);
	assert.equal(group.open, false, 'A settled failure does not open its group');
	click(summary);
	const row = group.querySelector('.is-failed').closest('details');
	assert.equal(row.open, false);
	assert.equal(row.querySelector('.opencode-tool-status').textContent, 'Failed');
	click(row.querySelector('summary'));
	assert.match(row.querySelector('.opencode-tool-body').textContent, /Error.*No such file/s);
});

test('reasoning joins work, and text, delegation and questions split the group in both settings', () => {
	const target = container();
	let showReasoning = true;
	const view = renderer(target, { showReasoning: () => showReasoning });
	const special = (name) => ({ ...tool(name), name });
	const content = [reasoning('Before work'), tool('one'), reasoning('First work'),
		special('task'), tool('two'), reasoning('Between calls'), tool('three'),
		special('question'), tool('four'), tool('five'), ...text('A break'), tool('six'), tool('seven')];
	const render = () => view.render([assistant('a1', content, { created: 0, completed: 20 })]);
	render();
	const body = target.querySelector('.opencode-message-body-assistant');
	const [before, first, task, second, question, third, prose, fourth] = body.children;
	assert.match(before.className, /opencode-part-reasoning/);
	assert.equal(task.querySelector('.opencode-tool-name').textContent, 'task');
	assert.equal(question.querySelector('.opencode-tool-name').textContent, 'question');
	assert.match(prose.className, /opencode-part-text/);
	const firstTool = first.querySelector('.opencode-part-tool');
	const secondTool = second.querySelector('.opencode-part-tool');
	assert.equal(first.querySelectorAll('.opencode-part-reasoning').length, 1);
	assert.deepEqual(Array.from(second.querySelector('.opencode-activity-group-body').children),
		[secondTool, second.querySelector('.opencode-part-reasoning'), second.querySelectorAll('.opencode-part-tool')[1]]);
	assert.equal(second.querySelector('summary').textContent, '1 file read', 'Reasoning adds a row but no tool count');
	click(first.querySelector('summary'));
	firstTool.querySelector('details').open = true;
	showReasoning = false;
	render();
	assert.deepEqual(Array.from(body.children), [firstTool, task, second, question, third, prose, fourth]);
	assert.equal(body.querySelector('.opencode-part-reasoning'), null);
	assert.equal(firstTool.querySelector('details').open, true);
	assert.equal(second.querySelector('summary').textContent, '1 file read');
	showReasoning = true;
	render();
	assert.equal(firstTool.closest('.opencode-activity-group').open, true, 'The explicit group choice survives the setting');
});

test('entries use a quoted prompt aside with accessible labels and no visible role text', () => {
	const target = container();
	renderer(target).render([
		user('u1', 'Plan the note.\n  Keep indentation.'),
		assistant('a1', text('First answer.'), { created: 1000, completed: 2000 }),
		assistant('a2', text('Second answer.'), { created: 2000, completed: 13400 }),
	]);
	const userEntry = target.querySelector('.opencode-message-user');
	assert.equal(userEntry.getAttribute('role'), 'group');
	assert.equal(userEntry.getAttribute('aria-label'), 'You');
	const callout = userEntry.querySelector('.callout[data-callout="prompt"]');
	assert.ok(callout, 'The prompt is a prompt-type callout');
	assert.ok(callout.querySelector('.callout-icon .svg-icon'), 'The callout title carries an icon');
	assert.equal(callout.querySelector('.callout-title-inner').textContent, 'You');
	assert.equal(callout.querySelector('.callout-content .opencode-prompt-text').textContent,
		'Plan the note.\n  Keep indentation.');
	assert.ok(userEntry.querySelector('.opencode-prompt.markdown-rendered'), 'Native Markdown rules apply around the prompt');
	const userBody = userEntry.querySelector('.opencode-message-body');
	assert.ok(userBody.classList.contains('opencode-message-body'));
	assert.ok(userBody.classList.contains('opencode-message-body-user'));
	assert.equal(target.querySelectorAll('.opencode-message-role').length, 0, 'No separate role elements');
	assert.equal(target.querySelectorAll('blockquote').length, 0, 'Neither prompt nor answers are quoted');

	const assistantEntries = target.querySelectorAll('.opencode-message-assistant');
	assert.equal(assistantEntries.length, 2);
	assert.equal(assistantEntries[0].getAttribute('aria-label'), 'OpenCode');
	const assistantBody = assistantEntries[0].querySelector('.opencode-message-body');
	assert.ok(assistantBody.classList.contains('opencode-message-body-assistant'));
	assert.equal(assistantEntries[0].textContent.includes('OpenCode'), false);
});

test('reasoning folds look like tool rows with an icon, one-line preview, and chevron affordance', () => {
	const target = container();
	const view = renderer(target, { showReasoning: () => true });
	view.render([assistant('a1', [reasoning('## Plan\n\n**Check** the `renderer` first.\n\nThen verify.'), ...text('Answer.')],
		{ created: 1000, completed: 2000 })]);
	const details = target.querySelector('details.opencode-reasoning');
	assert.ok(details);
	assert.equal(details.open, false, 'Reasoning starts folded');
	const summary = details.querySelector('summary');
	assert.ok(summary.classList.contains('opencode-disclosure-summary'));
	assert.ok(summary.querySelector('.opencode-disclosure-icon .opencode-disclosure-glyph .lucide-brain'),
		'The summary carries a reasoning icon');
	assert.ok(summary.querySelector('.opencode-disclosure-chevron .lucide-chevron-right'),
		'Hovering can swap the icon for a chevron');
	assert.equal(summary.querySelector('.opencode-reasoning-name').textContent, 'Reasoning');
	assert.equal(summary.querySelector('.opencode-reasoning-preview').textContent,
		'Plan Check the renderer first. Then verify.', 'The preview is one plain line');
	assert.equal(details.querySelector('.opencode-reasoning-body').textContent,
		'## Plan\n\n**Check** the `renderer` first.\n\nThen verify.', 'The full reasoning text stays Markdown');

	view.render([assistant('a1', [reasoning('Updated thoughts.'), ...text('Answer.')],
		{ created: 1000, completed: 2000 })]);
	assert.equal(target.querySelector('.opencode-reasoning-preview').textContent, 'Updated thoughts.',
		'The preview updates in place while streaming');
	view.render([assistant('a1', [reasoning('   '), ...text('Answer.')], { created: 1000, completed: 2000 })]);
	assert.equal(target.querySelector('.opencode-reasoning-preview').hidden, true, 'An empty preview is hidden');
});

test('reasoning stays out of the transcript unless the setting is enabled', () => {
	for (const options of [{}, { showReasoning: () => false }]) {
		const target = container();
		renderer(target, options).render([
			assistant('a1', [reasoning('Private deliberation.'), ...text('The answer.')],
				{ created: 1000, completed: 2000 }),
		]);
		assert.equal(target.querySelector('.opencode-reasoning'), null, 'No reasoning disclosure exists');
		assert.equal(target.querySelector('.opencode-part-reasoning'), null, 'No empty reasoning part is left behind');
		assert.equal(target.textContent.includes('Private deliberation.'), false,
			'Neither the preview nor the body reaches the DOM');
		assert.match(target.textContent, /The answer\./, 'The answer text still renders');
		assert.equal(target.querySelector('.opencode-message-footnote').textContent,
			'openai · gpt-5 · build · 1.0s', 'The footnote is unchanged');
	}
});

test('toggling reasoning live removes and recreates the disclosure around answers and tools', () => {
	const target = container();
	let show = true;
	const markdowns = [];
	const createMarkdown = (parent) => {
		const el = parent.createDiv({ cls: 'opencode-markdown markdown-rendered' });
		const record = {
			el,
			disposed: 0,
			set(value) { el.setText(value); },
			dispose() { record.disposed++; el.empty(); },
		};
		markdowns.push(record);
		return record;
	};
	const view = new ConversationRenderer(target, { createMarkdown, showReasoning: () => show });
	const message = (thought) => assistant('a1', [reasoning(thought), tool('t1'), ...text('Answer.')],
		{ created: 1000, completed: 2000 });

	view.render([message('First thought.')]);
	const details = target.querySelector('details.opencode-reasoning');
	assert.ok(details, 'Enabled reasoning renders the disclosure');
	assert.equal(details.querySelector('.opencode-reasoning-preview').textContent, 'First thought.');
	const reasoningMarkdown = markdowns.find((record) =>
		record.el.closest('.opencode-reasoning-body') && record.disposed === 0);
	assert.ok(reasoningMarkdown, 'The reasoning body has its own Markdown');
	assert.equal(reasoningMarkdown.el.textContent, 'First thought.');
	assert.ok(target.querySelector('details.opencode-tool'), 'The tool part renders');

	show = false;
	view.render([message('First thought. Continued.')]);
	assert.equal(target.querySelector('.opencode-reasoning'), null, 'The disclosure disappears on the next render');
	assert.equal(reasoningMarkdown.disposed, 1, 'Its Markdown is disposed rather than kept hidden');
	assert.ok(target.querySelector('details.opencode-tool'), 'The tool part stays');
	assert.match(target.textContent, /Answer\./, 'The answer text stays');
	assert.equal(markdowns.filter((record) => record.disposed === 0).length, 1,
		'Only the answer Markdown stays live');

	show = true;
	view.render([message('First thought. Continued.')]);
	const recreated = target.querySelector('details.opencode-reasoning');
	assert.ok(recreated, 'Enabling again recreates the disclosure');
	assert.equal(recreated.querySelector('.opencode-reasoning-preview').textContent, 'First thought. Continued.',
		'The preview shows the accumulated text');
	assert.equal(recreated.querySelector('.opencode-reasoning-body').textContent, 'First thought. Continued.',
		'The recreated body shows the accumulated reasoning Markdown');
	assert.ok(target.querySelector('details.opencode-tool'), 'The tool part is not recreated away');
	assert.match(target.textContent, /Answer\./);
});

test('a pending prompt keeps the callout shape and its status line', () => {
	const target = container();
	const view = renderer(target);
	view.render([], { id: 'pending-1', phase: 'sending', text: 'Draft\n  prompt' });
	const prompt = target.querySelector('.callout[data-callout="prompt"] .opencode-prompt-text');
	assert.equal(prompt.textContent, 'Draft\n  prompt');
	assert.equal(target.querySelector('.opencode-prompt-status').textContent, 'Sending…');
	assert.equal(target.querySelector('.opencode-message-user').classList.contains('is-uncertain'), false);

	view.render([], { id: 'pending-1', phase: 'uncertain', text: 'Draft\n  prompt' });
	assert.equal(target.querySelector('.opencode-prompt-status').textContent, 'Not confirmed');
	assert.equal(target.querySelector('.opencode-message-user').classList.contains('is-uncertain'), true);
});

test('a subagent result is recognized from metadata only, with a sane title', () => {
	const body = '<subagent sessionID="ses_child" state="completed" description="Find the note">\n## Report\n\nSee [[Note]].\n</subagent>';
	const marked = container();
	renderer(marked).render([synthetic('sub-marked', body, {
		source: 'subagent', agent: 'Explore', description: 'Find the note', state: 'completed' })]);
	const embed = marked.querySelector('.opencode-message-subagent');
	assert.ok(embed, 'A marked record becomes a subagent embed');
	assert.equal(embed.querySelector('.embed-title.markdown-embed-title').textContent,
		'Explore subagent · Find the note');
	assert.equal(embed.getAttribute('aria-label'), 'Explore subagent · Find the note');

	const unmarked = container();
	renderer(unmarked).render([synthetic('sub-unmarked', body)]);
	assert.equal(unmarked.querySelector('.opencode-message-subagent'), null,
		'The same text without metadata stays a generic note');
	assert.match(unmarked.querySelector('.opencode-message-synthetic summary').textContent, /^Synthetic note$/);
	assert.ok(unmarked.querySelector('.opencode-disclosure-text').textContent.includes('<subagent sessionID="ses_child"'),
		'The unmarked body stays plain text');

	const agentless = container();
	renderer(agentless).render([synthetic('sub-agentless', body,
		{ source: 'subagent', description: 'Find the note' })]);
	assert.equal(agentless.querySelector('.embed-title.markdown-embed-title').textContent,
		'Subagent · Find the note');

	const described = container();
	renderer(described).render([synthetic('sub-described', body,
		{ source: 'subagent', agent: 'Explore', state: 'completed' }, 'Summarize the note')]);
	assert.equal(described.querySelector('.embed-title.markdown-embed-title').textContent,
		'Explore subagent · Summarize the note', 'The record-level task description is used');

	const bare = container();
	renderer(bare).render([synthetic('sub-bare', body, { source: 'subagent' })]);
	assert.equal(bare.querySelector('.embed-title.markdown-embed-title').textContent, 'Subagent');

	const malformed = container();
	renderer(malformed).render([synthetic('sub-malformed', body,
		{ source: 'subagent', agent: 'Explore' }, 42)]);
	assert.equal(malformed.querySelector('.embed-title.markdown-embed-title').textContent, 'Explore subagent',
		'A non-string description is ignored');
});

test('a subagent report renders as a Markdown embed with an embed title instead of a disclosure', () => {
	const target = container();
	renderer(target).render([synthetic('sub', '<subagent sessionID="ses_child" state="completed" description="Find the note">\n## Report\n\n**Bold** and [[Note]].\n</subagent>', {
		source: 'subagent', agent: 'Explore', description: 'Find the note', state: 'completed' })]);
	const root = target.querySelector('.opencode-message.opencode-message-synthetic.opencode-message-subagent');
	assert.ok(root, 'The synthetic message carries the subagent class');
	const body = root.querySelector('.opencode-message-body-embed');
	assert.ok(body);
	const embed = body.querySelector('.internal-embed.markdown-embed.inline-embed.is-loaded');
	assert.ok(embed, 'The report is a native embed');
	const title = embed.querySelector('.embed-title.markdown-embed-title');
	assert.equal(title.textContent, 'Explore subagent · Find the note');
	assert.equal(root.getAttribute('aria-label'), title.textContent, 'The accessible name matches the title');
	assert.equal(root.querySelector('.opencode-subagent-caption'), null, 'No custom caption remains');
	assert.equal(root.querySelector('blockquote'), null, 'No synthetic quote frame is used');
	const markdown = embed.querySelector('.markdown-embed-content .opencode-markdown.markdown-rendered');
	assert.ok(markdown, 'The report uses a Markdown block inside the embed content');
	assert.match(markdown.textContent, /## Report/);
	assert.match(markdown.textContent, /\*\*Bold\*\* and \[\[Note\]\]\./);
	assert.equal(markdown.textContent.includes('<subagent'), false, 'The opening wrapper is absent');
	assert.equal(markdown.textContent.includes('</subagent>'), false, 'The closing wrapper is absent');
	assert.equal(target.innerHTML.includes('<subagent'), false, 'No wrapper tag reaches the document');
	assert.equal(root.querySelector('summary'), null, 'A report is not folded');
	assert.equal(root.querySelector('pre'), null, 'A report is not preformatted');
});

test('a cancelled subagent result keeps its report and names the state', () => {
	const target = container();
	renderer(target).render([synthetic('sub', '<subagent sessionID="ses_child" state="cancelled" description="Long task">\nPartial **report**.\n</subagent>', {
		source: 'subagent', agent: 'General', description: 'Long task', state: 'cancelled' })]);
	assert.equal(target.querySelector('.embed-title.markdown-embed-title').textContent,
		'General subagent · Long task · cancelled');
	assert.match(target.querySelector('.markdown-embed-content .opencode-markdown').textContent,
		/Partial \*\*report\*\*\./, 'The available report text stays visible');
});

test('a subagent report exposes the host embed link only when the record names a child', () => {
	const opened = [];
	const target = container();
	renderer(target, { openSubagent: (id) => opened.push(id) }).render([
		synthetic('sub', '<subagent sessionID="ses_child">\nReport.\n</subagent>', {
			source: 'subagent', agent: 'Explore', childID: 'ses_child' }),
	]);
	const link = target.querySelector('.markdown-embed .markdown-embed-link');
	assert.ok(link, 'The embed frame carries the host link');
	assert.equal(link.getAttribute('role'), 'button');
	assert.equal(link.getAttribute('tabindex'), '0');
	assert.equal(link.getAttribute('aria-label'), 'Open subagent session');
	assert.ok(link.querySelector('.svg-icon.lucide-maximize-2'), 'The anchor carries the host embed icon');
	click(link);
	assert.deepEqual(opened, ['ses_child'], 'A click opens the named child');
	keydown(link, { key: 'Enter' });
	keydown(link, { key: ' ' });
	assert.deepEqual(opened, ['ses_child', 'ses_child', 'ses_child'], 'Enter and Space activate the link');
	keydown(link, { key: 'a' });
	assert.equal(opened.length, 3, 'Other keys do nothing');

	for (const [name, metadata] of [
		['absent', { source: 'subagent', agent: 'Explore' }],
		['blank', { source: 'subagent', agent: 'Explore', childID: '   ' }],
	]) {
		const other = container();
		renderer(other).render([synthetic(`sub-${name}`, '<subagent>\nReport.\n</subagent>', metadata)]);
		assert.ok(other.querySelector('.opencode-message-subagent'), `${name}: the record is still a subagent report`);
		assert.equal(other.querySelector('.markdown-embed-link'), null, `${name}: no child id means no link`);
	}

	const unmarked = container();
	renderer(unmarked).render([synthetic('sub-no-source', '<subagent>\nReport.\n</subagent>',
		{ childID: 'ses_child', agent: 'Explore' })]);
	assert.equal(unmarked.querySelector('.opencode-message-subagent'), null,
		'A record without metadata.source is not a subagent result');
	assert.equal(unmarked.querySelector('.markdown-embed-link'), null);
});

test('a supplied prompt label attributes delegated task records', () => {
	const target = container();
	renderer(target, { promptLabel: 'Delegated task' }).render([user('u1', 'You are a subagent. Find the note.')]);
	const entry = target.querySelector('.opencode-message-user');
	assert.equal(entry.getAttribute('aria-label'), 'Delegated task');
	assert.equal(entry.querySelector('.callout-title-inner').textContent, 'Delegated task');
	assert.equal(entry.querySelector('.opencode-prompt-text').textContent, 'You are a subagent. Find the note.');

	const pending = container();
	renderer(pending, { promptLabel: 'Delegated task' }).render([],
		{ id: 'pending-1', phase: 'sending', text: 'Delegated prompt' });
	assert.equal(pending.querySelector('.opencode-message-user').getAttribute('aria-label'), 'Delegated task');
	assert.equal(pending.querySelector('.callout-title-inner').textContent, 'Delegated task');
});

test('an unchanged subagent embed keeps its nodes and is disposed with the record', () => {
	const target = container();
	const markdowns = [];
	const view = new ConversationRenderer(target, { createMarkdown: (parent) => {
		const el = parent.createDiv({ cls: 'opencode-markdown markdown-rendered' });
		const record = {
			el,
			disposed: 0,
			set(value) { el.setText(value); },
			dispose() { record.disposed++; el.empty(); },
		};
		markdowns.push(record);
		return record;
	} });
	const record = synthetic('sub', '<subagent sessionID="ses_child" state="completed" description="Find the note">\nReport.\n</subagent>', {
		source: 'subagent', agent: 'Explore', description: 'Find the note', state: 'completed' });
	view.render([record]);
	const title = target.querySelector('.embed-title.markdown-embed-title');
	const embed = target.querySelector('.internal-embed.markdown-embed');
	const markdown = target.querySelector('.markdown-embed-content .opencode-markdown');
	assert.ok(title && embed && markdown);

	view.render([record]);
	assert.equal(target.querySelector('.embed-title.markdown-embed-title'), title, 'The title node is kept');
	assert.equal(target.querySelector('.internal-embed.markdown-embed'), embed, 'The embed node is kept');
	assert.equal(target.querySelector('.markdown-embed-content .opencode-markdown'), markdown,
		'The Markdown node is kept');
	assert.equal(markdowns.length, 1, 'The body is rendered once');
	assert.equal(markdowns[0].disposed, 0);

	view.render([]);
	assert.equal(markdowns[0].disposed, 1, 'Removing the record disposes its Markdown');
	assert.equal(target.querySelector('.internal-embed.markdown-embed'), null);
	assert.equal(target.querySelector('.opencode-message-subagent'), null);
});

test('routine records stay quiet while failures, shell, compaction, and injected text remain reachable', () => {
	const target = container();
	renderer(target).render([
		{ id: 'idle-ok', type: 'idle', outcome: 'succeeded', time: { created: 1 } },
		{ id: 'agent', type: 'agent-switched', agent: 'build', time: { created: 2 } },
		{ id: 'model', type: 'model-switched', model: { providerID: 'openai', id: 'gpt-5' }, time: { created: 3 } },
		{ id: 'location', type: 'location-switched', location: { id: 'loc' }, time: { created: 4 } },
		{ id: 'idle-fail', type: 'idle', outcome: 'failed', time: { created: 5 },
			error: { type: 'unknown', message: 'The provider failed.' } },
		{ id: 'idle-stop', type: 'idle', outcome: 'interrupted', time: { created: 6 } },
		{ id: 'compact', type: 'compaction', status: 'running', reason: 'auto', summary: 'summary', time: { created: 7 } },
		{ id: 'shell', type: 'shell', shellID: 'sh', command: 'npm test', status: 'exited',
			time: { created: 8 },
			output: { output: 'all good', cursor: 0, size: 0, truncated: false, started: 0 } },
		{ id: 'skill', type: 'skill', skill: 'apply', name: 'apply', text: '<b>Injected skill</b>', time: { created: 9 } },
		{ id: 'system', type: 'system', text: '<i>System text</i>', time: { created: 10 } },
		{ id: 'synthetic', type: 'synthetic', text: '<u>Synthetic text</u>', time: { created: 11 } },
		{ id: 'synthetic-shell', type: 'synthetic', text: '<s>Replayed shell output</s>',
			metadata: { source: 'shell' }, time: { created: 12 } },
		{ id: 'synthetic-page', type: 'synthetic', text: '<em>Page answer</em>',
			metadata: { source: 'page-answer' }, time: { created: 13 } },
		{ id: 'future', type: 'future-record', text: '<script>unsafe()</script>', time: { created: 14 } },
	]);

	const body = target.textContent;
	for (const quiet of ['Execution succeeded.', 'agent-switched', 'model-switched', 'location-switched']) {
		assert.equal(body.includes(quiet), false, `Routine record stays out: ${quiet}`);
	}

	const outcomes = [...target.querySelectorAll('.opencode-outcome')];
	assert.deepEqual(outcomes.map((entry) => entry.textContent), [
		'Execution failed. The provider failed.', 'Execution interrupted.',
	]);
	assert.ok(outcomes[0].classList.contains('is-failed'));
	assert.ok(outcomes[1].classList.contains('is-interrupted'));
	assert.match(target.querySelector('.opencode-notice').textContent, /Compacting the conversation…/);

	const shell = target.querySelector('.opencode-message-shell details.opencode-disclosure');
	assert.ok(shell);
	assert.equal(shell.open, false, 'Shell output starts collapsed');
	assert.match(shell.querySelector('summary').textContent, /Shell · npm test/);
	assert.match(shell.querySelector('.opencode-disclosure-text').textContent, /all good/);

	const skill = target.querySelector('.opencode-message-skill');
	assert.match(skill.querySelector('summary').textContent, /^Skill · apply$/);
	assert.match(skill.querySelector('.opencode-disclosure-text').textContent, /<b>Injected skill<\/b>/);
	assert.equal(target.querySelectorAll('b').length, 0);

	assert.match(target.querySelector('.opencode-message-system summary').textContent, /^System note$/);
	const synthetics = [...target.querySelectorAll('.opencode-message-synthetic')];
	assert.equal(synthetics.length, 3);
	for (const entry of synthetics) {
		assert.match(entry.querySelector('summary').textContent, /^Synthetic note$/);
		assert.ok(entry.querySelector('pre.opencode-disclosure-text'));
	}

	const unknown = target.querySelector('.opencode-message-future-record');
	assert.match(unknown.querySelector('summary').textContent, /^System note$/);
	assert.equal(unknown.textContent.includes('future-record'), false, 'Unknown types do not leak their type name');
	assert.match(unknown.querySelector('.opencode-disclosure-text').textContent, /<script>unsafe\(\)<\/script>/);
	assert.equal(target.querySelectorAll('script').length, 0);

	const injected = [skill, target.querySelector('.opencode-message-system'),
		target.querySelector('.opencode-message-shell'), ...synthetics, unknown];
	for (const entry of injected) {
		assert.equal(entry.querySelector('.markdown-rendered'), null,
			'Injected text is not Markdown-rendered');
		assert.equal(entry.querySelector('.opencode-message-body-embed'), null, 'Injected text is not an embed');
		assert.ok(entry.querySelector('pre.opencode-disclosure-text'), 'Injected text stays plain text');
	}
	assert.equal(target.querySelectorAll('.markdown-rendered').length, 0, 'No Markdown frame exists for these records');
});

test('one faint footnote closes an assistant run with resolved labels and duration', () => {
	const target = container();
	renderer(target, {
		modelLabel: (model) => `Model ${model.id}`,
		agentLabel: (agent) => `Agent ${agent}`,
	}).render([
		user('u1', 'Explain.'),
		assistant('a1', text('One.'), { created: 10000, completed: 20000 }),
		assistant('a2', text('Two.'), { created: 20000, completed: 82000 }),
	]);
	const assistants = [...target.querySelectorAll('.opencode-message-assistant')];
	const footnotes = target.querySelectorAll('.opencode-message-footnote');
	assert.equal(footnotes.length, 1);
	assert.equal(assistants[0].querySelector('.opencode-message-footnote'), null);
	assert.equal(assistants[1].querySelector('.opencode-message-footnote'), footnotes[0]);
	assert.equal(footnotes[0].textContent, 'Model gpt-5 · Agent build · 1m 12s');
	assert.equal(footnotes[0].children.length, 0, 'The footnote is text only');
	assert.equal(footnotes[0].querySelector('button, [role="button"], [class*="badge"]'), null);
	assert.equal(footnotes[0].getAttribute('aria-label'), null);

	const fallback = container();
	renderer(fallback).render([assistant('a1', text('One.'), { created: 1000, completed: 14400 })]);
	assert.equal(fallback.querySelector('.opencode-message-footnote').textContent, 'openai · gpt-5 · build · 13.4s');
});

test('durations use 0.4s, 13.4s, and 1m 12s, and missing values are omitted', () => {
	const cases = [
		[1400, '0.4s'],
		[14400, '13.4s'],
		[73000, '1m 12s'],
	];
	for (const [completed, expected] of cases) {
		const target = container();
		renderer(target).render([assistant('a1', text('One.'), { created: 1000, completed })]);
		const footnote = target.querySelector('.opencode-message-footnote');
		assert.ok(footnote.textContent.endsWith(`· ${expected}`), `${expected} is shown`);
	}

	const partial = container();
	renderer(partial).render([{ id: 'a1', type: 'assistant', time: { created: 1000, completed: 1400 }, content: text('One.') }]);
	assert.equal(partial.querySelector('.opencode-message-footnote').textContent, '0.4s',
		'Missing model and agent values are omitted rather than placeholdered');

	const streaming = container();
	renderer(streaming).render([assistant('a1', text('One.'), { created: 1000 })]);
	assert.equal(streaming.querySelector('.opencode-message-footnote'), null, 'No footnote while streaming');
});

test('a footnote appears only on the last message of each contiguous run', () => {
	const target = container();
	renderer(target).render([
		assistant('a1', text('One.'), { created: 1000, completed: 2000 }),
		{ id: 'idle', type: 'idle', outcome: 'succeeded', time: { created: 2000 } },
		user('u1', 'Next.'),
		assistant('a2', text('Two.'), { created: 3000, completed: 3400 }),
		assistant('a3', text('Three.'), { created: 3400, completed: 4000 }),
	]);
	const assistants = [...target.querySelectorAll('.opencode-message-assistant')];
	assert.equal(assistants.length, 3);
	assert.equal(target.querySelectorAll('.opencode-message-footnote').length, 2);
	assert.ok(assistants[0].querySelector('.opencode-message-footnote'), 'The suppressed idle keeps the run contiguous');
	assert.equal(assistants[1].querySelector('.opencode-message-footnote'), null);
	assert.ok(assistants[2].querySelector('.opencode-message-footnote'));
});

const waitFor = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); };

const changedFile = (name = 'Notes/Example.md') => ({
	file: name, patch: `--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+new`,
	additions: 1, deletions: 1, status: 'modified',
});

test('an assistant turn that reports files gains a collapsed disclosure after its parts', () => {
	const target = container();
	const message = { ...assistant('a1', text('Answer.'), { created: 1000, completed: 2000 }),
		snapshot: { start: 's1', end: 's2', files: ['Notes/Example.md'] } };
	renderer(target, { changedFiles: { load: async () => [changedFile()] } }).render([message]);
	const details = target.querySelector('details.opencode-turn-changes');
	assert.ok(details, 'The turn exposes a changed-files disclosure');
	assert.equal(details.open, false, 'It starts folded');
	const summary = details.querySelector('summary');
	assert.match(summary.textContent, /^Changed files/);
	assert.match(summary.textContent, /Notes\/Example\.md/);
	assert.equal(summary.getAttribute('aria-label'), 'Changed files: Notes/Example.md');
	assert.ok(summary.querySelector('.opencode-disclosure-glyph .lucide-file-diff'), 'The row carries a file icon');
	assert.ok(summary.querySelector('.opencode-disclosure-chevron .lucide-chevron-right'), 'The row carries the chevron affordance');
	const body = target.querySelector('.opencode-message-body-assistant');
	assert.equal(body.lastElementChild, details, 'The disclosure trails the turn content');
	assert.ok(body.querySelector('.opencode-part-text'), 'The answer part stays above it');

	const none = container();
	renderer(none, { changedFiles: { load: async () => [changedFile()] } }).render([
		assistant('a1', text('No changes.'), { created: 1000, completed: 2000 }),
		{ ...assistant('a2', text('Empty list.'), { created: 2000, completed: 3000 }), snapshot: { files: [] } },
	]);
	assert.equal(none.querySelector('details.opencode-turn-changes'), null,
		'A turn without files shows no disclosure');

	const unset = container();
	renderer(unset).render([message]);
	assert.equal(unset.querySelector('details.opencode-turn-changes'), null,
		'A fixed turn diff surface and its disclosure only exists when the view is wired');
});

test('expanding a turn disclosure loads that turn and retries after a failure', async () => {
	const target = container();
	const calls = [];
	let attempts = 0;
	const view = renderer(target, { changedFiles: { load: async (message, bounds) => {
		calls.push({ id: message.id, bounds });
		if (++attempts === 1) throw new Error('private transport detail');
		return [changedFile()];
	} } });
	view.render([user('u1', 'Prompt.'),
		{ ...assistant('a1', text('Answer.'), { created: 1000, completed: 2000 }),
			snapshot: { start: 's1', end: 's2', files: ['Notes/Example.md'] } }]);
	const details = target.querySelector('details.opencode-turn-changes');
	assert.equal(calls.length, 0, 'Nothing is fetched while collapsed');
	details.open = true;
	details.dispatchEvent(new Event('toggle'));
	await waitFor();
	assert.equal(calls.length, 1, 'Expansion makes one bounded request');
	assert.deepEqual(calls[0], { id: 'a1', bounds: { from: 'u1', to: 'u1' } },
		'The turn is bounded by its own user prompt');
	const error = details.querySelector('.opencode-diff-error');
	assert.match(error.textContent, /Unable to load changes\./);
	assert.equal(target.textContent.includes('private transport detail'), false, 'Upstream detail is not shown');
	const retry = error.querySelector('button');
	assert.equal(retry.textContent, 'Retry');
	retry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
	await waitFor();
	assert.equal(calls.length, 2);
	assert.equal(details.querySelectorAll('details.opencode-file').length, 1);
	assert.equal(details.querySelector('.opencode-diff-error'), null);
});

test('turning off a snapshot removes only the changed-files disclosure', () => {
	const target = container();
	const withFiles = { ...assistant('a1', text('Answer.'), { created: 1000, completed: 2000 }),
		snapshot: { start: 's1', end: 's2', files: ['Notes/Example.md'] } };
	const view = renderer(target, { changedFiles: { load: async () => [changedFile()] } });
	view.render([withFiles]);
	assert.ok(target.querySelector('details.opencode-turn-changes'));
	view.render([{ ...withFiles, snapshot: { start: 's1', end: 's2' } }]);
	assert.equal(target.querySelector('details.opencode-turn-changes'), null);
	assert.match(target.textContent, /Answer\./, 'The turn content survives');
	assert.ok(target.querySelector('.opencode-message-footnote'), 'The footnote survives');
});

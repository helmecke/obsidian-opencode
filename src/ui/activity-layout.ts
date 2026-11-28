import { segmentActivity, summarizeActivity } from './activity-groups';
import type { ActivityPart, ActivityPhase, ActivitySummary } from './activity-groups';
import { createDisclosureIcon } from './disclosure-icon';

export type ActivityRow = ActivityPart & { key: string; root: HTMLElement };

const phaseIcons: Record<ActivityPhase, string> = {
	explore: 'search', edit: 'file-diff', run: 'terminal', other: 'wrench',
};
const liveRows = 7;

/** Leave already ordered nodes alone; use state-preserving moves where the host supports them. */
export function placeInOrder(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
	const target = parent as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
	let cursor = parent.firstChild;
	for (const node of nodes) {
		if (node === cursor) {
			cursor = cursor.nextSibling;
		} else if (target.moveBefore && node.parentNode && node.isConnected === parent.isConnected
			&& node.getRootNode() === parent.getRootNode()) {
			target.moveBefore(node, cursor);
		} else {
			parent.insertBefore(node, cursor);
		}
	}
}

interface GroupView {
	element: HTMLDetailsElement;
	summary: HTMLElement;
	icon: HTMLElement;
	phase: ActivityPhase;
	label: HTMLElement;
	body: HTMLElement;
	detached: DocumentFragment;
	keys: Set<string>;
	anchor: string;
	window?: ReadonlySet<string>;
}

/** Reconcile groups without owning or recreating any of the part views. */
export class ActivityLayout {
	private groups: GroupView[] = [];
	private readonly openByPart = new Map<string, boolean>();
	private liveGroup?: { view: GroupView; parts: readonly ActivityRow[] };

	constructor(private readonly container: HTMLElement, private readonly reading?: (group: HTMLElement) => boolean) {}

	render(rows: readonly ActivityRow[], live: boolean): void {
		const segments = segmentActivity(rows, live);
		const newest = live ? [...segments].reverse().find((segment) => segment.type === 'group') : undefined;
		const previousLive = this.liveGroup?.view;
		const pausedWindow = previousLive && this.reading?.(previousLive.element) ? previousLive.window : undefined;
		this.liveGroup = undefined;
		const present = new Set(rows.map(({ key }) => key));
		for (const key of this.openByPart.keys()) if (!present.has(key)) this.openByPart.delete(key);
		const unmatched = new Set(this.groups);
		const groups: GroupView[] = [];
		const roots: HTMLElement[] = [];
		for (const segment of segments) {
			if (segment.type === 'part') {
				roots.push(segment.part.root);
				continue;
			}
			const { run } = segment;
			const summary = summarizeActivity(run);
			if (!summary.hasHeader) {
				roots.push(...run.parts.map(({ root }) => root));
				continue;
			}
			const keys = new Set(run.parts.map(({ key }) => key));
			const group = this.matchGroup(unmatched, keys) ?? this.createGroup(summary.phase, run.parts[0]!.key);
			unmatched.delete(group);
			group.keys = keys;
			if (!keys.has(group.anchor)) group.anchor = run.parts[0]!.key;
			if (group.phase !== summary.phase) {
				const icon = createDisclosureIcon(group.summary, phaseIcons[summary.phase]);
				group.icon.replaceWith(icon);
				group.icon = icon;
				group.phase = summary.phase;
			}
			this.updateLabel(group, summary.line);
			const isLive = segment === newest;
			if (isLive) this.liveGroup = { view: group, parts: run.parts };
			// The live slice follows overlapping rows even when another disclosure
			// has more overlap with the merged group and owns its container.
			const held = isLive && pausedWindow && run.parts.some(({ key }) => pausedWindow.has(key))
				? pausedWindow : undefined;
			this.updateWindow(group, run.parts, isLive, held);
			groups.push(group);
			roots.push(group.element);
		}
		placeInOrder(this.container, roots);
		for (const group of unmatched) group.element.remove();
		this.groups = groups;
	}

	resumeLiveWindow(): void {
		const live = this.liveGroup;
		if (live && !this.reading?.(live.view.element)) this.updateWindow(live.view, live.parts, true);
	}

	private updateLabel(group: GroupView, line: ActivitySummary['line']): void {
		const label = line.map(({ text }) => text).join(' · ');
		if (group.label.textContent === label) return;
		group.label.empty();
		for (const [index, item] of line.entries()) {
			if (index) group.label.append(' · ');
			if (item.error) group.label.createSpan({ cls: 'opencode-activity-group-failed', text: item.text });
			else group.label.append(item.text);
		}
	}

	private updateWindow(group: GroupView, parts: readonly ActivityRow[], live: boolean,
		held?: ReadonlySet<string>): void {
		let explicit: boolean | undefined;
		for (const key of group.keys) {
			const open = this.openByPart.get(key);
			if (open !== undefined) explicit = Boolean(explicit || open);
		}
		group.element.open = explicit ?? live;
		group.window = live ? held ?? new Set(parts.slice(-liveRows).map(({ key }) => key)) : undefined;
		const visible = [];
		for (const { key, root } of parts) {
			if (!group.window || group.window.has(key)) visible.push(root);
			else if (root.parentNode !== group.detached) group.detached.appendChild(root);
		}
		placeInOrder(group.body, visible);
	}

	private matchGroup(unmatched: ReadonlySet<GroupView>, keys: ReadonlySet<string>): GroupView | undefined {
		let best: GroupView | undefined;
		let bestOverlap = 0;
		for (const group of unmatched) {
			let overlap = 0;
			for (const key of keys) if (group.keys.has(key)) overlap++;
			if (overlap > bestOverlap || (overlap && overlap === bestOverlap && group.element.open && !best?.element.open)) {
				best = group;
				bestOverlap = overlap;
			}
		}
		return best;
	}

	private createGroup(phase: ActivityPhase, anchor: string): GroupView {
		const element = this.container.createEl('details', { cls: 'opencode-activity-group' });
		const summary = element.createEl('summary', { cls: 'opencode-disclosure-summary opencode-activity-group-summary' });
		const icon = createDisclosureIcon(summary, phaseIcons[phase]);
		const label = summary.createSpan({ cls: 'opencode-activity-group-label' });
		const body = element.createDiv({ cls: 'opencode-activity-group-body' });
		const detached = element.ownerDocument.createDocumentFragment();
		const group: GroupView = { element, summary, icon, phase, label, body, detached, anchor, keys: new Set() };
		// Native pointer and keyboard activation both dispatch a click before toggling.
		summary.addEventListener('click', (event) => {
			if (event.defaultPrevented) return;
			for (const key of group.keys) this.openByPart.delete(key);
			this.openByPart.set(group.anchor, !element.open);
		});
		return group;
	}
}

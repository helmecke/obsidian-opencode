import { segmentActivity, summarizeActivity } from './activity-groups';
import type { ActivityPart } from './activity-groups';

export type ActivityRow = ActivityPart & { key: string; root: HTMLElement };

/** Leave already ordered nodes alone; use state-preserving moves where the host supports them. */
export function placeInOrder(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
	const move = (parent as HTMLElement & { moveBefore?(node: Node, before: Node | null): void }).moveBefore;
	let cursor = parent.firstChild;
	for (const node of nodes) {
		if (node === cursor) {
			cursor = cursor.nextSibling;
		} else if (move && node.parentNode && node.isConnected === parent.isConnected
			&& node.getRootNode() === parent.getRootNode()) {
			move.call(parent, node, cursor);
		} else {
			parent.insertBefore(node, cursor);
		}
	}
}

interface GroupView {
	element: HTMLDetailsElement;
	summary: HTMLElement;
	body: HTMLElement;
	keys: Set<string>;
}

/** Reconcile groups without owning or recreating any of the part views. */
export class ActivityLayout {
	private groups: GroupView[] = [];

	constructor(private readonly container: HTMLElement) {}

	render(rows: readonly ActivityRow[], live: boolean): void {
		const unmatched = new Set(this.groups);
		const groups: GroupView[] = [];
		const roots: HTMLElement[] = [];
		for (const segment of segmentActivity(rows, live)) {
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
			const group = this.matchGroup(unmatched, keys) ?? this.createGroup();
			unmatched.delete(group);
			group.keys = keys;
			const label = summary.line.map(({ text }) => text).join(' · ');
			if (group.summary.textContent !== label) group.summary.setText(label);
			placeInOrder(group.body, run.parts.map(({ root }) => root));
			groups.push(group);
			roots.push(group.element);
		}
		placeInOrder(this.container, roots);
		for (const group of unmatched) group.element.remove();
		this.groups = groups;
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

	private createGroup(): GroupView {
		const element = this.container.createEl('details', { cls: 'opencode-activity-group' });
		const summary = element.createEl('summary');
		const body = element.createDiv({ cls: 'opencode-activity-group-body' });
		return { element, summary, body, keys: new Set() };
	}
}

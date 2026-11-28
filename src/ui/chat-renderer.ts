import { Component, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import type { App, OpenViewState, PaneType, TFile } from 'obsidian';
import type { ModelRef, FileDiffInfo } from '@opencode/client';
import type { SynchronizationState } from '../state/synchronization';
import type { DiffAccessor } from '../opencode/diffs';
import { ConversationRenderer } from './conversation';
import type { ConversationOptions, MarkdownLike } from './conversation';
import { attachLinkRouter, MarkdownBlock, splitInternalLink } from './markdown';
import type { LinkEnvironment } from './markdown';
import { appendTab, LinkStack, reservedNoteLeaf } from './link-stack';
import type { FormValue } from './form-card';
import type { PermissionDecision } from './permission-card';
import { ChatComposer } from './chat-composer';
import { ChatInteractionsPanel } from './chat-interactions-panel';
import type { AttachmentSources, MessageAttachment } from './composer-attachments';
import { createIconButton, setNativeDisabled } from './native-controls';
import { ComposerSuggest } from './composer-suggest';

const VAULT_ROOT_SOURCE = '';

export interface ChatViewHandlers {
	retryConnection(): void;
	send(): void;
	retryPrompt(): void;
	dismissPrompt(): void;
	stop(): void;
	setAgent(agent: string): void;
	setModel(model: ModelRef): void;
	replyPermission(id: string, decision: PermissionDecision): void;
	replyForm(id: string, answer: Record<string, FormValue>): void;
	cancelForm(id: string): void;
	loadOptions(): void;
	loadSkills(): Promise<void>;
	loadCommands(): Promise<void>;
	openSubagent(childID: string): void;
	openDiffFile(file: FileDiffInfo): void;
	copyDiff(patch: string): Promise<void>;
	attachSelection(): void;
	attachActiveNote(): void;
	attachmentSources(): AttachmentSources;
}

/** Owns the chat DOM: element creation, control wiring, and state-to-DOM updates. */
export class ChatRenderer {
	private contentEl?: HTMLElement;
	private opening?: Component;
	private state?: SynchronizationState;
	private viewError?: string;
	private statusEl?: HTMLElement;
	private statusIconEl?: HTMLElement;
	private statusTextEl?: HTMLElement;
	private errorEl?: HTMLElement;
	private messagesEl?: HTMLElement;
	private interactions?: ChatInteractionsPanel;
	private composer?: ChatComposer;
	private retryButton?: HTMLButtonElement;
	private attachButton?: HTMLButtonElement;
	private conversation?: ConversationRenderer;
	private conversationOptions?: ConversationOptions;
	private activityNearBottom?: boolean;
	private suggestions?: ComposerSuggest;
	private parentTitle?: string;
	private signatures = { errors: '' };

	constructor(private readonly app: App, private readonly handlers: ChatViewHandlers,
		private readonly showReasoning?: () => boolean, private readonly linkStack?: LinkStack,
		private readonly diffAccessor?: DiffAccessor) {}

	get statusElement(): HTMLElement | undefined { return this.statusEl; }
	get retryElement(): HTMLButtonElement | undefined { return this.retryButton; }
	get messagesElement(): HTMLElement | undefined { return this.messagesEl; }
	get interactionsElement(): HTMLElement | undefined { return this.interactions?.element; }
	get agentSelectElement(): HTMLSelectElement | undefined { return this.composer?.agentSelect; }
	get modelSelectElement(): HTMLSelectElement | undefined { return this.composer?.modelSelect; }
	get variantSelectElement(): HTMLSelectElement | undefined { return this.composer?.variantSelect; }
	get stopButtonElement(): HTMLButtonElement | undefined { return this.composer?.stopButton; }
	get sendButtonElement(): HTMLButtonElement | undefined { return this.composer?.sendButton; }
	get composerElement(): HTMLTextAreaElement | undefined { return this.composer?.element; }
	get attachButtonElement(): HTMLButtonElement | undefined { return this.attachButton; }
	get attachmentElements(): HTMLButtonElement[] { return this.composer?.attachmentElements ?? []; }

	mount(contentEl: HTMLElement, opening: Component): void {
		this.contentEl = contentEl;
		this.opening = opening;
		this.build();
		this.attachRendering(opening);
	}

	refresh(state: SynchronizationState, viewError?: string, parentTitle?: string): void {
		if (!this.opening) return;
		this.state = state;
		this.viewError = viewError;
		this.parentTitle = parentTitle;
		const readOnly = this.isReadOnly(state);
		if (this.conversationOptions) this.conversationOptions.promptLabel = readOnly ? 'Delegated task' : undefined;
		this.composer?.setReadOnly(readOnly ? this.readOnlyHint() : undefined);
		this.updateStatus();
		this.updateMessages();
		this.interactions?.update(state);
		this.composer?.update(state);
		this.updateAttachButton();
		this.updateErrors();
	}

	dispose(): void {
		this.conversation?.dispose();
		this.conversation = undefined;
		this.interactions?.dispose();
		this.interactions = undefined;
		this.signatures = { errors: '' };
		this.contentEl = undefined;
		this.opening = undefined;
		this.state = undefined;
		this.statusEl = undefined;
		this.statusIconEl = undefined;
		this.statusTextEl = undefined;
		this.errorEl = undefined;
		this.messagesEl = undefined;
		this.composer = undefined;
		this.retryButton = undefined;
		this.attachButton = undefined;
		this.suggestions = undefined;
		this.conversationOptions = undefined;
		this.parentTitle = undefined;
	}

	setRetryDisabled(disabled: boolean): void {
		if (this.retryButton) setNativeDisabled(this.retryButton, disabled);
	}

	composerText(): string {
		return this.composer?.text ?? '';
	}

	composerAttachments(): MessageAttachment[] {
		return this.composer?.listAttachments() ?? [];
	}

	attachComposer(attachment: MessageAttachment): void {
		this.composer?.addAttachment(attachment);
	}

	clearComposerAttachmentsIf(sent: readonly MessageAttachment[]): void {
		this.composer?.clearAttachmentsIf(sent);
	}

	clearComposerAttachments(): void {
		this.composer?.clearAttachments();
	}

	/** Re-evaluate attach availability after the active editor or selection changes. */
	refreshComposer(): void {
		if (this.state) this.composer?.update(this.state);
		this.updateAttachButton();
	}

	clearComposerIf(text: string): void {
		this.composer?.clearIf(text);
	}

	setComposerText(text: string): void {
		this.composer?.setText(text);
	}

	focusComposer(): void {
		this.composer?.focus();
	}

	private build(): void {
		if (!this.contentEl) return;
		this.errorEl = this.contentEl.createDiv({ cls: 'opencode-chat-errors' });
		this.messagesEl = this.contentEl.createDiv({ cls: 'opencode-chat-messages markdown-preview-view' });
		this.interactions = new ChatInteractionsPanel(
			this.contentEl.createDiv({ cls: 'opencode-chat-interactions' }),
			{ ...this.handlers, focusComposer: () => this.composer?.focus() });

		this.composer = new ChatComposer(this.contentEl.createDiv({ cls: 'opencode-chat-composer' }), {
			send: () => this.handlers.send(),
			retryPrompt: () => this.handlers.retryPrompt(),
			dismissPrompt: () => this.handlers.dismissPrompt(),
			setAgent: (agent) => this.handlers.setAgent(agent),
			setModel: (model) => this.handlers.setModel(model),
			stop: () => this.handlers.stop(),
			completionOpen: () => this.suggestions?.isCompletionOpen() ?? false,
		});

		const meta = this.composer.metaElement;
		this.statusEl = meta.createDiv({
			cls: 'opencode-chat-status',
			attr: { role: 'status', 'aria-live': 'polite' },
		});
		this.statusIconEl = this.statusEl.createSpan({
			cls: 'opencode-chat-status-icon',
			attr: { 'aria-hidden': 'true' },
		});
		this.statusIconEl.hidden = true;
		this.statusTextEl = this.statusEl.createSpan({
			cls: 'opencode-chat-status-text',
			text: 'Connecting…',
		});
		this.retryButton = createIconButton(meta, {
			icon: 'refresh-cw',
			label: 'Retry discovery',
		});
		setNativeDisabled(this.retryButton, true);
		this.attachButton = createIconButton(meta, {
			icon: 'paperclip',
			label: 'Attach selection or active note',
		});
		this.attachButton.hidden = true;
	}

	private attachRendering(opening: Component): void {
		if (!this.messagesEl || !this.contentEl) return;
		const messages = this.messagesEl;
		const options: ConversationOptions = {
			createMarkdown: (container): MarkdownLike => new MarkdownBlock(
				{ app: this.app, component: opening, sourcePath: VAULT_ROOT_SOURCE }, container),
			modelLabel: (model) => this.modelLabel(model),
			agentLabel: (agent) => this.agentLabel(agent),
			showReasoning: this.showReasoning,
			isReadingActivity: (group) => !(this.activityNearBottom ?? this.isNearBottom(messages))
				|| group.contains(group.ownerDocument.activeElement),
			openSubagent: (childID) => this.handlers.openSubagent(childID),
			changedFiles: this.diffAccessor ? {
				load: (message, bounds) => {
					const id = this.state?.snapshot?.selected?.id;
					if (!id || !this.diffAccessor) return Promise.resolve([]);
					return this.diffAccessor.load(id, bounds);
				},
				open: (file) => this.handlers.openDiffFile(file),
				copy: (patch) => this.handlers.copyDiff(patch),
				notify: (message) => { new Notice(message); },
			} : undefined,
		};
		this.conversationOptions = options;
		this.conversation = new ConversationRenderer(this.messagesEl, options);
		const conversation = this.conversation;
		opening.registerDomEvent(messages, 'scroll', () => conversation.resumeLiveWindows(), { passive: true });
		opening.registerDomEvent(messages, 'focusout', () => {
			// Focusout fires before activeElement points at the incoming focus target.
			queueMicrotask(() => {
				if (this.conversation === conversation) conversation.resumeLiveWindows();
			});
		});
		const environment: LinkEnvironment = {
			resolve: (linkpath, sourcePath) => this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath),
			open: (href, sourcePath, paneType) => this.openLink(href, sourcePath, paneType),
			notify: (message) => { new Notice(message); },
		};
		attachLinkRouter(this.messagesEl, VAULT_ROOT_SOURCE, environment, opening);
		if (!this.retryButton || !this.composer) return;
		// AbstractInputSuggest declares an input element but only needs value, events and a rectangle.
		const suggestions = new ComposerSuggest(
			this.app, this.composer.element as unknown as HTMLInputElement, {
				loadSkills: () => this.handlers.loadSkills(),
				getSkills: () => this.state?.skills,
				loadCommands: () => this.handlers.loadCommands(),
				getCommands: () => this.state?.commands,
			});
		this.suggestions = suggestions;
		opening.register(() => suggestions.dispose());
		opening.registerDomEvent(this.retryButton, 'click', () => this.handlers.retryConnection());
		if (this.attachButton) {
			opening.registerDomEvent(this.attachButton, 'click', () => this.openAttachMenu());
		}
	}

	/** A native menu beside Retry discovery offers only the sources that exist now. */
	private openAttachMenu(): void {
		const sources = this.handlers.attachmentSources();
		if (!this.attachButton) return;
		const menu = new Menu();
		if (sources.selection) {
			menu.addItem((item) => item.setTitle('Attach selection').setIcon('text-select')
				.onClick(() => this.handlers.attachSelection()));
		}
		if (sources.activeNote) {
			menu.addItem((item) => item.setTitle('Attach active note').setIcon('file-text')
				.onClick(() => this.handlers.attachActiveNote()));
		}
		if (!sources.selection && !sources.activeNote) {
			menu.addItem((item) => item.setTitle('Open a note or select text to attach').setDisabled(true));
		}
		const rect = this.attachButton.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom });
	}

	/** The icon stays available as the attach affordance; only the actions gate on a source. */
	private updateAttachButton(): void {
		if (!this.attachButton) return;
		const readOnly = this.isReadOnly(this.state);
		this.attachButton.hidden = readOnly;
		setNativeDisabled(this.attachButton, readOnly || this.state?.phase !== 'ready');
	}

	/**
	 * Route a link by the pointer's pane type. The chat leaf never navigates. A
	 * plain click reuses an existing note tab, preferring one outside the chat's
	 * group; a new tab and a plain click without a note tab are appended to the
	 * chat's own split.
	 */
	private openLink(href: string, sourcePath: string, paneType: PaneType | boolean): void {
		const workspace = this.app.workspace;
		if (paneType === 'split') {
			if (this.linkStack) this.linkStack.open(href, sourcePath);
			else void workspace.openLinkText(href, sourcePath, 'split');
			return;
		}
		if (paneType === 'window') {
			void workspace.openLinkText(href, sourcePath, 'window');
			return;
		}
		const newTab = paneType === 'tab' || paneType === true;
		const file = this.linkFile(href, sourcePath);
		if (!file) {
			void workspace.openLinkText(href, sourcePath, newTab ? 'tab' : false);
			return;
		}
		const chat = this.linkStack?.chatLeaf;
		if (!newTab) {
			const reserved = reservedNoteLeaf(workspace, chat);
			if (reserved) {
				void reserved.openFile(file, this.linkOpenState(href));
				return;
			}
		}
		// A new tab, and a plain click with no reusable note tab, belong to the
		// split that holds the chat, not the last focused split or a new group.
		const leaf = chat ? appendTab(workspace, chat) : undefined;
		if (!leaf) {
			void workspace.openLinkText(href, sourcePath, 'tab');
			return;
		}
		void leaf.openFile(file, this.linkOpenState(href));
	}

	private linkFile(href: string, sourcePath: string): TFile | null {
		const { linkpath } = splitInternalLink(href);
		if (!linkpath) return null;
		try {
			return this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		} catch {
			return null;
		}
	}

	private linkOpenState(href: string): OpenViewState {
		const { subpath } = splitInternalLink(href);
		return subpath ? { active: true, eState: { subpath } } : { active: true };
	}

	private updateStatus(): void {
		const state = this.state;
		if (!state || !this.statusEl || !this.retryButton) return;
		const execution = state.conversation?.execution;
		switch (state.phase) {
			case 'ready': {
				if (state.connection?.phase === 'starting') {
					this.setStatus(state.connection.error ? 'Restarting OpenCode…' : 'Starting OpenCode…');
					setNativeDisabled(this.retryButton, true);
					break;
				}
				if (state.connection?.phase === 'failed' && state.connection.error) {
					this.setStatus(state.connection.error);
					setNativeDisabled(this.retryButton, false);
					break;
				}
				const label = `Connected${this.connectionLabel(state)}${execution && execution !== 'unknown' ? ` · ${this.executionLabel(execution)}` : ''}`;
				const icon = execution === 'failed'
					? undefined
					: state.connection?.mode === 'managed' ? 'server' : 'plug';
				this.setStatus(label, icon);
				setNativeDisabled(this.retryButton, false);
				break;
			}
			case 'synchronizing':
				this.setStatus(state.connection?.phase === 'starting'
					? (state.connection.error ? 'Restarting OpenCode…' : 'Starting OpenCode…')
					: state.snapshot ? 'Reconnecting…' : 'Synchronizing conversation…');
				setNativeDisabled(this.retryButton, true);
				break;
			case 'retrying':
				this.setStatus(`${state.error ?? 'Connection lost.'} Retrying in ${state.delay ?? 0} ms…`);
				setNativeDisabled(this.retryButton, true);
				break;
			case 'exhausted':
				this.setStatus(state.error ?? 'Unable to synchronize. Retry discovery.');
				setNativeDisabled(this.retryButton, false);
				break;
			case 'disposed':
				this.setStatus('Plugin disabled.');
				setNativeDisabled(this.retryButton, true);
				break;
			default:
				this.setStatus('Connecting…');
				setNativeDisabled(this.retryButton, false);
		}
	}

	private setStatus(text: string, icon?: string): void {
		if (!this.statusEl || !this.statusIconEl || !this.statusTextEl) return;
		this.statusTextEl.setText(text);
		this.statusEl.toggleClass('is-icon-only', Boolean(icon));
		this.statusIconEl.hidden = !icon;
		if (icon) {
			setIcon(this.statusIconEl, icon);
			setTooltip(this.statusIconEl, text);
		} else {
			this.statusIconEl.empty();
		}
	}

	private connectionLabel(state: SynchronizationState): string {
		return state.connection?.mode === 'managed' ? ' · Managed service'
			: state.connection?.mode === 'shared' ? ' · Shared service' : '';
	}

	private executionLabel(execution: string): string {
		return execution === 'running' ? 'Executing' : execution === 'succeeded' ? 'Answered'
			: execution === 'failed' ? 'Failed' : execution === 'interrupted' ? 'Stopped' : 'Ready';
	}

	/** Only delegated children carry a parent; forks and top-level conversations stay editable. */
	private isReadOnly(state: SynchronizationState | undefined): boolean {
		return Boolean(state?.snapshot?.selected?.parentID);
	}

	private readOnlyHint(): string {
		const parent = this.parentTitle?.trim();
		return parent ? `Subagent session. Continue in ${parent}.` : 'Subagent session. Read-only.';
	}

	/** Resolve display names from the refreshed catalog; fall back to the message's IDs. */
	private modelLabel(model: ModelRef): string {
		const match = this.state?.models?.find((item) =>
			item.providerID === model.providerID && (item.modelID ?? item.id) === model.id);
		return match ? `${match.providerID} · ${match.name}` : `${model.providerID} · ${model.id}`;
	}

	private agentLabel(agent: string): string {
		return this.state?.agents?.find((item) => item.id === agent)?.name || agent;
	}

	private updateMessages(): void {
		if (!this.state || !this.conversation || !this.messagesEl) return;
		const nearBottom = this.isNearBottom(this.messagesEl);
		this.activityNearBottom = nearBottom;
		try {
			this.conversation.render(this.state.conversation?.messages ?? [], this.state.pendingPrompt);
		} finally {
			this.activityNearBottom = undefined;
		}
		if (nearBottom) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
	}

	private isNearBottom(messages: HTMLElement): boolean {
		return messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80;
	}

	private updateErrors(): void {
		const state = this.state;
		if (!state || !this.errorEl) return;
		const messages: string[] = [];
		if (state.error && (state.phase === 'retrying' || state.phase === 'exhausted')) messages.push(state.error);
		if (this.viewError) messages.push(this.viewError);
		// A failed command is shown with its retained text in the composer card.
		if (state.actionError && state.actionError !== state.commandError) messages.push(state.actionError);
		if (state.optionsError) messages.push(state.optionsError);
		const signature = JSON.stringify([messages, Boolean(state.optionsError)]);
		if (signature === this.signatures.errors) return;
		this.signatures.errors = signature;
		this.errorEl.empty();
		this.errorEl.hidden = messages.length === 0;
		for (const message of messages) this.errorEl.createEl('p', { text: message });
		if (state.optionsError) {
			const retry = this.errorEl.createEl('button', { text: 'Retry agent and model list' });
			retry.addEventListener('click', () => this.handlers.loadOptions());
		}
	}
}

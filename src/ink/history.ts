import type { InkItem } from "./model";

/**
 * Snapshot undo/redo. Items are treated as immutable, so a snapshot is just
 * the array of references and costs one pointer per item.
 */
export class InkHistory {
	private readonly undoStack: InkItem[][] = [];
	private readonly redoStack: InkItem[][] = [];

	constructor(private readonly limit = 200) {}

	/** Record the state *before* a change. */
	push(before: readonly InkItem[]): void {
		this.undoStack.push(before.slice());
		if (this.undoStack.length > this.limit) this.undoStack.shift();
		this.redoStack.length = 0;
	}

	undo(current: readonly InkItem[]): InkItem[] | null {
		const previous = this.undoStack.pop();
		if (!previous) return null;
		this.redoStack.push(current.slice());
		return previous;
	}

	redo(current: readonly InkItem[]): InkItem[] | null {
		const next = this.redoStack.pop();
		if (!next) return null;
		this.undoStack.push(current.slice());
		return next;
	}

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	clear(): void {
		this.undoStack.length = 0;
		this.redoStack.length = 0;
	}
}

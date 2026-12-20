export type TriggerKey = {
	key: string;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
};

export type TriggerTarget = {
	tagName?: string;
	isContentEditable?: boolean;
};

/** Whether this browser is Firefox, where Ctrl/Cmd+Shift+P is taken by the browser. */
export const isFirefox = (userAgent: string): boolean =>
	/Firefox\//i.test(userAgent);

/** Whether the key event is aimed at a field where `/` is a character, not a command. */
export function isEditableTarget(target: TriggerTarget | undefined): boolean {
	const tag = target?.tagName?.toUpperCase() ?? "";
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		target?.isContentEditable === true
	);
}

/**
 * What a key press asks of the command palette: `palette` for Ctrl/Cmd+Shift+P outside
 * Firefox, `slash` for `/` outside a field, or undefined when the key is not ours.
 */
export function paletteTrigger(
	event: TriggerKey,
	target: TriggerTarget | undefined,
	firefox: boolean,
): "palette" | "slash" | undefined {
	if (event.altKey) return undefined;
	if (
		!firefox &&
		(event.ctrlKey || event.metaKey) &&
		event.shiftKey &&
		event.key.toLowerCase() === "p"
	) {
		return "palette";
	}
	if (
		event.key === "/" &&
		!event.ctrlKey &&
		!event.metaKey &&
		!isEditableTarget(target)
	) {
		return "slash";
	}
	return undefined;
}

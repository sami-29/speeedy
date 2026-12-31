import type { Page } from "@playwright/test";

/**
 * What is wrong with the layout of the page as it is now: two controls that lie over each
 * other or touch, a control that runs off the side of the screen, a button whose words do not fit,
 * and a page that scrolls sideways. An empty list is a sound layout.
 */
export function layoutFaults(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const faults: string[] = [];
		const width = document.documentElement.clientWidth;
		const scrolls = document.documentElement.scrollWidth - width;
		if (scrolls > 1) faults.push(`the page is ${scrolls}px too wide`);

		// Inside a box that scrolls or clips, only the part that shows counts.
		const shown = (el: Element) => {
			const box = el.getBoundingClientRect();
			let { left, right, top, bottom } = box;
			let sideways = false;
			for (let up = el.parentElement; up; up = up.parentElement) {
				const style = getComputedStyle(up);
				if (up === document.body || up === document.documentElement) break;
				const clip = up.getBoundingClientRect();
				if (style.overflowX !== "visible") {
					sideways = true;
					left = Math.max(left, clip.left);
					right = Math.min(right, clip.right);
				}
				if (style.overflowY !== "visible") {
					top = Math.max(top, clip.top);
					bottom = Math.min(bottom, clip.bottom);
				}
			}
			return { left, right, top, bottom, sideways };
		};
		const pinned = (el: Element) => {
			for (let up: Element | null = el; up; up = up.parentElement) {
				if (/fixed|sticky/.test(getComputedStyle(up).position)) return up;
			}
			return null;
		};
		const name = (el: Element) =>
			(
				el.getAttribute("aria-label") ||
				el.textContent?.trim().replace(/\s+/g, " ") ||
				el.getAttribute("name") ||
				el.id ||
				el.tagName
			).slice(0, 40);

		// Only words that show: a control's hidden name and its tooltip are laid out past its edge.
		const wordsSpill = (el: Element) => {
			if (getComputedStyle(el).display === "inline") return false;
			const box = el.getBoundingClientRect();
			const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			while (words.nextNode()) {
				const parent = words.currentNode.parentElement;
				if (
					!parent?.checkVisibility({
						visibilityProperty: true,
						opacityProperty: true,
					}) ||
					parent.closest(".sr-only, [role=tooltip]")
				)
					continue;
				const range = document.createRange();
				range.selectNodeContents(words.currentNode);
				for (const line of range.getClientRects())
					if (line.left < box.left - 1 || line.right > box.right + 1)
						return true;
			}
			return false;
		};

		// Two drawn buttons need air between them. Links and bare icons have room inside their edge.
		const drawn = (el: Element) => {
			const style = getComputedStyle(el);
			return (
				parseFloat(style.borderRightWidth) > 0 ||
				!/, 0\)$|transparent/.test(style.backgroundColor)
			);
		};
		// The parts of one control: a segment group, or the tabs of the home page demo.
		const joined = (a: Element, b: Element) =>
			a.parentElement === b.parentElement &&
			a.parentElement?.matches(".segment-group, .mode-tabs");

		const controls = [
			...document.querySelectorAll<HTMLElement>(
				'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="slider"]',
			),
		]
			.filter(
				(el) =>
					el.checkVisibility({
						visibilityProperty: true,
						opacityProperty: true,
					}) && !el.closest(".sr-only, [inert]"),
			)
			.map((el) => ({ el, pin: pinned(el), ...shown(el) }))
			.filter((c) => c.right - c.left > 1 && c.bottom - c.top > 1);

		for (const [i, a] of controls.entries()) {
			if (!a.sideways && (a.left < -0.5 || a.right > width + 0.5))
				faults.push(`"${name(a.el)}" runs off the side`);
			if (a.el.matches("button, a") && wordsSpill(a.el))
				faults.push(`the words of "${name(a.el)}" do not fit`);
			for (const b of controls.slice(i + 1)) {
				if (a.el.contains(b.el) || b.el.contains(a.el) || a.pin !== b.pin)
					continue;
				const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
				const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
				if (x > 0.5 && y > 0.5)
					faults.push(
						`"${name(a.el)}" and "${name(b.el)}" overlap by ${x.toFixed(1)} × ${y.toFixed(1)}px`,
					);
				else if (
					Math.max(x, y) > 4 &&
					Math.min(x, y) > -3 &&
					drawn(a.el) &&
					drawn(b.el) &&
					!joined(a.el, b.el)
				)
					faults.push(`"${name(a.el)}" and "${name(b.el)}" touch`);
			}
		}
		return faults;
	});
}

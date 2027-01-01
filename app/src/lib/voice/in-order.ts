/** Settles each piece of work with its own outcome, but never before the work passed in ahead of it. */
export function createInOrder(): <W>(work: Promise<W>) => Promise<W> {
	let last: Promise<unknown> = Promise.resolve();
	return (work) => {
		const before = last;
		// Never rejects: one failed step would otherwise fail every step asked after it, and
		// whatever waits on the line would stop for the rest of the page's life.
		last = work.then(
			() => before,
			() => before,
		);
		return last.then(() => work);
	};
}

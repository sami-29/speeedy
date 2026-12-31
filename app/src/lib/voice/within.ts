export const TIMED_OUT = Symbol("timed out");

/** `work`, or `TIMED_OUT` if it takes longer than `ms`. The timer does not outlive the race. */
export async function within<T>(
	work: Promise<T>,
	ms: number,
): Promise<T | typeof TIMED_OUT> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<typeof TIMED_OUT>((resolve) => {
				timer = setTimeout(() => resolve(TIMED_OUT), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

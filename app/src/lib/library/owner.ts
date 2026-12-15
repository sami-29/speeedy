/** The owner field of a record: the Account's ID, or nothing when there is none. */
export const ownedBy = (account: unknown): { owner?: string } =>
	typeof account === "string" && account !== "" ? { owner: account } : {};

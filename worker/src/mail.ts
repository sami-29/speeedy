/** One message Speeedy sends. Plain text only: no images, no links to track. */
export interface Mail {
	to: string;
	subject: string;
	text: string;
}

/**
 * The one way the Worker sends email: Cloudflare Email Service through the `EMAIL` binding.
 * Moving to another sender changes this function and nothing else. Says whether the message
 * went out. A failure is logged without the error, which can carry the recipient's address.
 */
export async function sendMail(env: Env, mail: Mail): Promise<boolean> {
	try {
		await env.EMAIL.send({
			from: env.MAIL_FROM,
			to: mail.to,
			subject: mail.subject,
			text: mail.text,
		});
		return true;
	} catch {
		console.error("mail: send failed");
		return false;
	}
}

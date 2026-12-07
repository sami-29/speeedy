/** One message Speeedy sends. Plain text only: no images, no links to track. */
export interface Mail {
	to: string;
	subject: string;
	text: string;
}

/**
 * The one way the Worker sends email: Cloudflare Email Service through the `EMAIL` binding.
 * Moving to another sender changes this function and nothing else.
 */
export async function sendMail(env: Env, mail: Mail): Promise<void> {
	await env.EMAIL.send({
		from: env.MAIL_FROM,
		to: mail.to,
		subject: mail.subject,
		text: mail.text,
	});
}

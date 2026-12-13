import { FEEDBACK_MESSAGE_MAX } from "@speeedy/contracts";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { X } from "lucide";
import { icon } from "../utils/icons.js";
import { classicTelemetry } from "./classic-telemetry.js";
import {
	RETIREMENT_DATE_META,
	validRetirementDate,
} from "./retirement-date.js";
import "../components/ui/dialog.js";

type Status = "idle" | "sending" | "sent" | "failed" | "rate_limited";

const NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const retirementDateFormat = new Intl.DateTimeFormat("en", {
	dateStyle: "long",
	timeZone: "UTC",
});

/**
 * The navigation strip on Classic's non-reading pages. Feedback goes through the same
 * endpoint and event as 2.0's feedback form (see classic-telemetry.ts).
 */
@customElement("classic-banner")
export class ClassicBanner extends LitElement {
	protected override createRenderRoot() {
		return this;
	}

	@state() private open = false;
	@state() private message = "";
	@state() private status: Status = "idle";

	private opener: HTMLElement | null = null;

	private show = (event: Event): void => {
		event.preventDefault();
		this.opener = event.currentTarget as HTMLElement;
		this.open = true;
		this.message = "";
		this.status = "idle";
		requestAnimationFrame(() => this.querySelector("textarea")?.focus());
	};

	private hide = (): void => {
		this.open = false;
		this.opener?.focus();
	};

	private submit = async (event: Event): Promise<void> => {
		event.preventDefault();
		if (!this.message.trim() || this.status === "sending") return;
		const trap =
			this.querySelector<HTMLInputElement>('input[name="website"]')?.value ??
			"";
		this.status = "sending";
		this.status = await classicTelemetry()
			.sendMissing(this.message, trap)
			.catch((): Status => "failed");
	};

	private renderDialog() {
		if (!this.open) return nothing;
		const sending = this.status === "sending";
		return html`
      <speeedy-dialog open @speeedy-dialog-close=${this.hide}>
        <div class="w-[min(28rem,calc(100vw-2rem))] bg-base-100 rounded-2xl shadow-2xl border border-base-200">
          <div class="p-6">
            <div class="flex justify-between items-center mb-4">
              <h3 class="font-semibold text-lg" id="classic-missing-title">What is missing from 2.0?</h3>
              <button type="button" class="btn btn-ghost btn-circle btn-sm" aria-label="Close" @click=${this.hide}>
                ${icon(X, "w-4 h-4")}
              </button>
            </div>
            ${
							this.status === "sent"
								? html`
                <div class="py-6" role="status">
                  <p class="font-medium text-lg">Thank you.</p>
                  <p class="text-ui-muted mt-1">Every message is read, and it helps decide what 2.0 gets next.</p>
                  <button type="button" class="btn btn-ghost mt-6" @click=${this.hide}>Close</button>
                </div>
              `
								: html`
                <form class="flex flex-col gap-4" aria-labelledby="classic-missing-title" @submit=${this.submit}>
                  <label class="flex flex-col gap-1.5">
                    <span class="text-sm text-ui-muted">What did you use in Classic that 2.0 does not do yet?</span>
                    <textarea
                      name="message"
                      class="textarea textarea-bordered w-full min-h-32"
                      maxlength=${FEEDBACK_MESSAGE_MAX}
                      .value=${this.message}
                      @input=${(e: Event) => {
												this.message = (e.target as HTMLTextAreaElement).value;
											}}
                    ></textarea>
                  </label>
                  <div aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden">
                    <label>Website <input type="text" name="website" tabindex="-1" autocomplete="off" /></label>
                  </div>
                  <p class="text-ui-muted text-sm">
                    Only this message is sent: no email, no account. Please leave out anything personal.
                  </p>
                  ${
										this.status === "failed"
											? html`<p class="text-error text-sm" role="alert">Could not send. Try again in a moment.</p>`
											: nothing
									}
                  ${
										this.status === "rate_limited"
											? html`<p class="text-error text-sm" role="alert">Too many messages just now. Wait a minute and try again.</p>`
											: nothing
									}
                  <button type="submit" class="btn btn-primary" ?disabled=${!this.message.trim() || sending}>
                    ${sending ? "Sending…" : "Send"}
                  </button>
                </form>
              `
						}
          </div>
        </div>
      </speeedy-dialog>
    `;
	}

	private renderRetirementNotice() {
		const flag = validRetirementDate(
			document.querySelector<HTMLMetaElement>(
				`meta[name="${RETIREMENT_DATE_META}"]`,
			)?.content,
		);
		if (!flag) return nothing;
		const retirement = Date.parse(flag);
		const now = new Date();
		const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
		if (retirement <= today || retirement > today + NOTICE_WINDOW_MS)
			return nothing;
		return html`<p>Speeedy Classic will retire on <time datetime=${flag}>${retirementDateFormat.format(retirement)}</time>.</p>`;
	}

	override render() {
		return html`
      <div class="border-b border-base-200/80 bg-base-200/30 px-4 py-1.5 text-center text-sm" role="region" aria-label="Speeedy Classic">
        <p>
          <a href="/library" class="underline underline-offset-2">Back to Speeedy 2.0</a>
          <span aria-hidden="true">·</span>
          <a href="#classic-missing-title" class="underline underline-offset-2" aria-haspopup="dialog" @click=${this.show}>Tell us what's missing</a>
        </p>
        ${this.renderRetirementNotice()}
      </div>
      ${this.renderDialog()}
    `;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		"classic-banner": ClassicBanner;
	}
}

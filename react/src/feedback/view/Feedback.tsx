import { type FormEvent, type ReactElement, useContext, useRef, useState } from "react";
import { Dialog, DialogTrigger, Heading, Input, Label, Popover, TextArea, TextField } from "react-aria-components";
import { Button } from "../../ui/Button";
import { GUTTER_PX } from "../../ui/gutter";
import { Warn } from "../../ui/Warn";
import { type Draft, feedbackSent, maySend, type Screen, type Sending } from "../feedback";
import styles from "./Feedback.module.css";
import { FeedbackOfferContext } from "./offer";

interface Props {
  screen: Screen;
  placement: "bottom end" | "top start";
  /** How far the form opens from its button, and along it, in px: each screen lines it up with what's there. */
  offset: number;
  crossOffset?: number;
  /** The button that opens it. */
  children: ReactElement;
}

/** Draws nothing where no feedback is taken. */
export function Feedback({ screen, placement, offset, crossOffset = 0, children }: Props) {
  const offer = useContext(FeedbackOfferContext);
  // Kept out here, so what's typed is still there when the form is closed by mistake and opened again.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sending, setSending] = useState<Sending>({ kind: "idle" });
  const text = useRef<HTMLTextAreaElement>(null);
  if (offer === null) return null;
  const shown = draft ?? { text: "", replyTo: offer.replyTo };

  async function send(event: FormEvent) {
    event.preventDefault();
    // One at a time: a second press would send a second email.
    if (!maySend(shown, sending)) return;
    setSending({ kind: "under way" });
    const sent = await feedbackSent(shown, screen);
    setSending(sent);
    if (sent.kind !== "sent") return;
    setDraft({ ...shown, text: "" });
    // Send has nothing to send now, and a disabled button would drop focus to the body.
    text.current?.focus();
  }

  return (
    <DialogTrigger onOpenChange={(isOpen) => isOpen && sending.kind === "sent" && setSending({ kind: "idle" })}>
      {children}
      <Popover
        placement={placement}
        offset={offset}
        crossOffset={crossOffset}
        containerPadding={GUTTER_PX}
        className={styles.popover}
      >
        <Dialog aria-labelledby="feedback-heading" className={styles.dialog}>
          <Heading id="feedback-heading" level={2} className={styles.heading}>
            Feedback
          </Heading>
          <form className={styles.form} onSubmit={(event) => void send(event)}>
            <TextField
              className={styles.field}
              value={shown.text}
              onChange={(typed) => setDraft({ ...shown, text: typed })}
              maxLength={offer.maxChars}
              autoFocus
            >
              <Label>What went wrong, or what would help?</Label>
              <TextArea ref={text} className={styles.text} rows={5} />
            </TextField>
            <TextField
              className={styles.field}
              type="email"
              value={shown.replyTo}
              onChange={(typed) => setDraft({ ...shown, replyTo: typed })}
            >
              <Label>Your email, if you'd like a reply</Label>
              <Input className={styles.input} autoComplete="email" spellCheck={false} />
            </TextField>
            <p className={styles.sentWith}>
              Sent with it: your browser's name, this version of squid-pdf, and the numbers our log gave your last few
              requests. Never your document, or anything in it.
            </p>
            <div className={styles.foot}>
              <p className={styles.status} role="status">
                {sending.kind === "sent" && sending.sentence}
                {sending.kind === "failed" && <Warn mark>{sending.detail}</Warn>}
              </p>
              <Button type="submit" variant="primary" isDisabled={!maySend(shown, sending)}>
                Send
              </Button>
            </div>
          </form>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

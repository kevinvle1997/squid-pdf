import { type FormEvent, type ReactElement, useId, useState } from "react";
import {
  Dialog,
  DialogTrigger,
  Heading,
  Input,
  Label,
  Popover,
  type PopoverProps,
  TextArea,
  TextField,
} from "react-aria-components";
import { Button } from "../../ui/Button";
import { GUTTER_PX } from "../../ui/gutter";
import { Icon } from "../../ui/Icon";
import { NameTip } from "../../ui/Tooltip";
import { Warn } from "../../ui/Warn";
import {
  type Draft,
  EMPTY_DRAFT,
  type FeedbackOffer,
  feedbackSent,
  replyToShown,
  type Screen,
  type Sending,
} from "../feedback";
import styles from "./Feedback.module.css";
import { unsendableIn } from "./unsendable";

interface Props {
  offer: FeedbackOffer;
  screen: Screen;
  placement: PopoverProps["placement"];
  offset?: number;
  children: ReactElement;
}

/** The draft is kept here, outside the popover, so a press outside it loses nothing typed. */
export function Feedback({ offer, screen, placement, offset, children }: Props) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [sending, setSending] = useState<Sending>({ kind: "idle" });
  const headingId = useId();

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second press would send it twice.
    if (sending.kind === "under way") return;
    const unsendable = unsendableIn(event.currentTarget);
    if (unsendable !== null) {
      setSending({ kind: "failed", detail: unsendable });
      return;
    }
    setSending({ kind: "under way" });
    const answer = await feedbackSent(draft, { from: offer.from, screen });
    setSending(answer);
    if (answer.kind === "sent") setDraft((now) => ({ ...now, written: "" }));
  }

  function write(written: string) {
    setDraft((now) => ({ ...now, written }));
    if (sending.kind === "sent") setSending({ kind: "idle" });
  }

  return (
    <DialogTrigger>
      {children}
      <Popover placement={placement} offset={offset} containerPadding={GUTTER_PX} className={styles.popover}>
        <Dialog aria-labelledby={headingId} className={styles.dialog}>
          <Heading id={headingId} level={2} className={styles.heading}>
            Feedback
          </Heading>
          <p className={styles.kept}>
            Only your words reach us, with your browser's name and this version of squid-pdf: never your document, its
            name or its text.
          </p>
          {/* Checked as it's sent, and said under Send: a line under the field, going as the field is left, would move Send from under the pointer. */}
          <form className={styles.form} noValidate onSubmit={(event) => void send(event)}>
            <TextField className={styles.field} value={draft.written} onChange={write}>
              <Label>What happened, or what would help</Label>
              <TextArea className={styles.written} rows={5} />
            </TextField>
            <TextField
              className={styles.field}
              type="email"
              value={replyToShown(draft, offer.from)}
              onChange={(replyTo) => setDraft((now) => ({ ...now, replyTo }))}
            >
              <Label>Your email, if you'd like a reply</Label>
              <Input className={styles.input} autoComplete="email" spellCheck={false} />
            </TextField>
            <Button
              type="submit"
              variant="primary"
              className={styles.send}
              isDisabled={draft.written.trim() === "" || sending.kind === "under way"}
            >
              Send
            </Button>
          </form>
          <p className={styles.status} role="status">
            {sending.kind === "sent" && sending.sentence}
            {sending.kind === "failed" && <Warn mark>{sending.detail}</Warn>}
          </p>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

/** The editor's bar's: a quiet icon, named in its tooltip. */
export function FeedbackButton({ offer, offset }: { offer: FeedbackOffer; offset: number }) {
  return (
    <Feedback offer={offer} screen="editor" placement="bottom end" offset={offset}>
      <NameTip name="Feedback" placement="bottom">
        <Button variant="quiet" className={styles.button} aria-label="Feedback">
          <SpeechMark />
        </Button>
      </NameTip>
    </Feedback>
  );
}

function SpeechMark() {
  return (
    <Icon width={16}>
      <path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z" />
    </Icon>
  );
}

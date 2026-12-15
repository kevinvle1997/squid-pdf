import { useRef } from "react";
import { isFileDropItem, useDrop } from "react-aria";
import { Button as AriaButton, FileTrigger } from "react-aria-components";
import type { DocumentsLeft } from "../../api/types";
import type { FeedbackOffer } from "../../feedback/feedback";
import { Feedback } from "../../feedback/view/Feedback";
import { AfterDelay } from "../../ui/AfterDelay";
import { Button } from "../../ui/Button";
import { Num } from "../../ui/Num";
import { SheetScreen } from "../../ui/SheetScreen";
import { Warn } from "../../ui/Warn";
import type { Persisted } from "../localPersistence";
import { type Landing, shareSent } from "../open";
import styles from "./Drop.module.css";

const PERCENT = new Intl.NumberFormat("en", { style: "percent" });
const TIME = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en", { day: "numeric", month: "long" });
const WHOLE = new Intl.NumberFormat("en");
const PLURAL = new Intl.PluralRules("en");

interface Props {
  landing: Landing;
  termsHref: string | null;
  feedback: FeedbackOffer | null;
  persisted: Persisted<unknown> | null;
  forgetFailed: string | null;
  signedInAs: string | null;
  documentsLeft: DocumentsLeft | null;
  paidUntil: number | null;
  payment: { sentence: string; failed: boolean } | null;
  goingToStripe: boolean;
  onPay: (() => void) | null;
  onManageBilling: (() => void) | null;
  onSignOut: () => void;
  onChoose: (file: File) => void;
  onReopen: () => void;
  onForget: () => void;
}

export function Drop({
  landing,
  termsHref,
  feedback,
  persisted,
  forgetFailed,
  signedInAs,
  documentsLeft,
  paidUntil,
  payment,
  goingToStripe,
  onPay,
  onManageBilling,
  onSignOut,
  onChoose,
  onReopen,
  onForget,
}: Props) {
  const offered = landing.kind === "waiting" ? persisted : null;
  const choose = useRef<HTMLButtonElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  // Not React Aria's DropZone: it adds a hidden button for keyboard drops, a Tab stop that does nothing here.
  // Choose a PDF is the keyboard's way in.
  const { dropProps, isDropTarget } = useDrop({
    ref: zone,
    onDrop: async (event) => {
      const item = event.items.find(isFileDropItem);
      if (item !== undefined) onChoose(await item.getFile());
    },
  });
  return (
    <div ref={zone} className={styles.zone} data-drop-target={isDropTarget || undefined} {...dropProps}>
      <SheetScreen
        title={
          <>
            <span className={styles.byPointer}>Drop</span>
            <span className={styles.byTouch}>Open</span> a PDF <mark className={styles.typed}>here</mark>
          </>
        }
        sheetClassName={styles.sheet}
        foot={<Facts termsHref={termsHref} feedback={feedback} />}
      >
        <p className={styles.then}>
          Then <span className={styles.byPointer}>click</span>
          <span className={styles.byTouch}>tap</span> any word to fix it.
        </p>
        <FileTrigger acceptedFileTypes={["application/pdf"]} onSelect={(files) => files?.[0] && onChoose(files[0])}>
          <Button ref={choose} variant="primary" className={styles.choose} isDisabled={landing.kind === "opening"}>
            Choose a PDF
          </Button>
        </FileTrigger>
        <p className={styles.status} role="status">
          {landing.kind === "opening" && <Progress {...landing} />}
          {landing.kind === "failed" && <Warn mark>{landing.detail}</Warn>}
          {landing.kind === "month used" && <Warn mark>{landing.detail}</Warn>}
          {offered !== null && forgetFailed !== null && <Warn mark>{forgetFailed}</Warn>}
          {payment !== null && (payment.failed ? <Warn mark>{payment.sentence}</Warn> : payment.sentence)}
        </p>
        {landing.kind === "month used" && onPay !== null && (
          <Button className={styles.pay} onPress={onPay} isDisabled={goingToStripe}>
            Pay for no limit
          </Button>
        )}
        {offered !== null && (
          <div className={styles.persisted}>
            <p className={styles.persistedSentence}>
              Your changes to {offered.file.name} are kept in this browser until {TIME.format(offered.until)}.
            </p>
            <div className={styles.persistedActions}>
              <Button onPress={onReopen}>Open it again</Button>
              {/* Quiet beside it: opening is the likely press, and deleting can't be undone. */}
              {/* Its offer goes once deleted, so focus goes on to the sheet's one action, never to body. */}
              <Button
                variant="quiet"
                onPress={() => {
                  choose.current?.focus();
                  onForget();
                }}
              >
                Delete it now
              </Button>
            </div>
          </div>
        )}
        {signedInAs !== null && (
          <p className={styles.signedIn}>
            <span>Signed in as {signedInAs}</span>
            {documentsLeft !== null && landing.kind !== "month used" && <LeftThisMonth {...documentsLeft} />}
            {paidUntil !== null && <span>No document limit until {DAY.format(paidUntil * 1000)}</span>}
            {onManageBilling !== null && (
              <Button variant="quiet" onPress={onManageBilling} isDisabled={goingToStripe}>
                Manage billing
              </Button>
            )}
            {/* Its line goes once signed out, so focus goes on to the sheet's one action, never to body. */}
            <Button
              variant="quiet"
              onPress={() => {
                choose.current?.focus();
                onSignOut();
              }}
            >
              Sign out
            </Button>
          </p>
        )}
      </SheetScreen>
    </div>
  );
}

function LeftThisMonth({ left, monthly }: DocumentsLeft) {
  const documents = PLURAL.select(monthly) === "one" ? "document" : "documents";
  return (
    <span>
      <Num>{WHOLE.format(left)}</Num> of <Num>{WHOLE.format(monthly)}</Num> {documents} left this month
    </span>
  );
}

function Facts({ termsHref, feedback }: { termsHref: string | null; feedback: FeedbackOffer | null }) {
  return (
    <div className={styles.facts}>
      <div className={styles.promise}>
        <h2 className={styles.promiseTitle}>
          {/* An hour is the server's IDLE_S, held to these words by tests/documents/test_store.py. */}
          We <mark>delete your file</mark> an hour after you're done.
        </h2>
        <p className={styles.promiseSentence}>
          After that, we keep no copy of it or your edits. squid-pdf is open source, so you can{" "}
          <a className={styles.source} href={__SOURCE_CODE__}>
            read the code that does it
          </a>
          .
          {termsHref !== null && (
            <>
              {" "}
              <a className={styles.terms} href={termsHref}>
                Terms of use
              </a>
            </>
          )}
          {feedback !== null && (
            <>
              {" "}
              <Feedback offer={feedback} screen="landing" placement="top end">
                <AriaButton className={styles.feedback}>Feedback</AriaButton>
              </Feedback>
            </>
          )}
        </p>
      </div>
      <ul className={styles.factList}>
        <Fact title="Fix any word">Click it and type.</Fact>
        <Fact title="Know before you save">We'll tell you if a change won't look the same.</Fact>
      </ul>
    </div>
  );
}

function Fact({ title, children }: { title: string; children: string }) {
  return (
    <li className={styles.fact}>
      <span className={styles.factTitle}>{title}</span>
      <span className={styles.factSentence}>{children}</span>
    </li>
  );
}

/** A quick open shows nothing. */
function Progress({ name, sent, total }: { name: string; sent: number; total: number }) {
  const share = shareSent({ sent, total });
  if (share === null) return <AfterDelay>Reading the text of {name}</AfterDelay>;
  return (
    <AfterDelay>
      Sending {name} <Num>{PERCENT.format(share)}</Num>
    </AfterDelay>
  );
}

import { Button } from "react-aria-components";
import type { PageInfo } from "../../api/types";
import { Icon } from "../../ui/Icon";
import { splitAfter } from "../export";
import { useEditor, useEditorState } from "./context";
import { sheetWidthOf } from "./geometry";
import styles from "./SplitHere.module.css";

export function SplitHere({ after, shownNumber, info }: { after: number; shownNumber: number; info: PageInfo }) {
  const editor = useEditor();
  const exporting = useEditorState((state) => state.exporting);
  return (
    <div className={styles.split} style={sheetWidthOf(info)}>
      <Button
        className={styles.button}
        aria-label={`Split after page ${shownNumber}`}
        // Pending, not disabled: a disabled button drops the focus it holds to body.
        isPending={exporting}
        onPress={() => void splitAfter(editor, after)}
      >
        <Scissors />
        Split here
      </Button>
    </div>
  );
}

function Scissors() {
  return (
    <Icon width={14}>
      <circle cx="3.25" cy="3.5" r="2.25" />
      <circle cx="3.25" cy="10.5" r="2.25" />
      <path d="M5 9.07 13 2.5M5 4.93 13 11.5" />
    </Icon>
  );
}
